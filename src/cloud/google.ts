// Google: sign-in through the Chrome profile (getAuthToken), or a pop-up where the browser has none (Edge); sync in
// the Drive app data folder (scope drive.appdata), a hidden folder that only Tippani can see and the user can delete
// from Drive's settings (Manage apps). Plain REST: no Google client library.
import { identityApi } from "../browser";
import type { KeyValueStore } from "../kv";
import { authorId, cloudCall, type AuthProvider, type CloudStorage, type FetchFn } from "./provider";

/** Google's OpenID userinfo endpoint; the `userinfo.email` and `userinfo.profile` scopes let it return email and name. */
export const USERINFO_URL = "https://www.googleapis.com/oauth2/v3/userinfo";

/**
 * Sign-in scopes (the manifest's oauth2.scopes): email and profile, for the license server's account id and the
 * account's name. Nothing more is asked to buy or activate Pro.
 */
export const GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
] as const;

/** Asked when the user turns sync on: drive.appdata, a hidden app folder only the app can see. */
export const DRIVE_SCOPES = ["https://www.googleapis.com/auth/drive.appdata"] as const;

type Fetch = FetchFn;

/** Google through the Chrome profile: the account is the profile's. */
export function browserIdentity(fetchFn: Fetch = (url, init) => fetch(url, init)): AuthProvider {
  const identity = identityApi();
  const self: AuthProvider = {
    id: "google",
    available: Boolean(identity?.getAuthToken),
    storageScopes: DRIVE_SCOPES,
    signInToken: (interactive) => self.accessToken(interactive),
    storage: (accessToken) => googleDrive(accessToken, fetchFn),
    async accessToken(interactive, extraScopes = []) {
      if (!identity?.getAuthToken) return null;
      try {
        // `scopes` replaces the manifest's list, so it names the sign-in scopes too.
        const result = await identity.getAuthToken({ interactive, ...(extraScopes.length && { scopes: [...GOOGLE_SCOPES, ...extraScopes] }) });
        return result?.token ?? null;
      } catch {
        // Not signed in to Chrome, consent declined, or the window was closed.
        return null;
      }
    },
    async invalidate(accessToken) {
      await identity?.removeCachedAuthToken?.({ token: accessToken }).catch(() => {});
    },
    async profile(accessToken) {
      try {
        const res = await fetchFn(USERINFO_URL, { headers: { Authorization: `Bearer ${accessToken}` } });
        if (!res.ok) return { email: null, name: null };
        const body = (await res.json()) as { email?: unknown; name?: unknown; sub?: unknown };
        return {
          email: typeof body.email === "string" && body.email.includes("@") ? body.email : null,
          name: typeof body.name === "string" && body.name.trim() ? body.name.trim().slice(0, 100) : null,
          id: typeof body.sub === "string" && body.sub ? await authorId("google", body.sub) : null,
        };
      } catch {
        return { email: null, name: null };
      }
    },
  };
  return self;
}

/** Google's OAuth endpoint for the pop-up sign-in. */
export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";

/** Where the pop-up sign-in keeps its token and the account it was for. */
export const WEB_AUTH_STORAGE_KEY = "googleAuth";

interface WebAuthCache {
  token: string;
  /** Epoch seconds. */
  expiresAt: number;
  /** The account, so a silent refresh picks it when several are signed in to Google. */
  email: string | null;
  /** The scopes this token was granted (older caches: the sign-in ones). */
  scopes?: string[];
}

/** The browser's pop-up auth flow, injectable for tests. */
export interface WebAuthFlow {
  redirectUrl: string;
  /** The final redirect URL (with the token in its fragment), or undefined if it didn't finish. */
  launch(url: string, interactive: boolean): Promise<string | undefined>;
}

export interface WebAuthOptions {
  clientId: string;
  scopes: readonly string[];
  area: KeyValueStore;
  flow: WebAuthFlow;
  fetchFn?: Fetch;
  nowSeconds?: () => number;
}

/**
 * Google sign-in in a pop-up (launchWebAuthFlow) for browsers without chrome.identity's
 * getAuthToken: Edge. Like Chrome, the user signs in once; after that tokens come silently
 * (cached for their hour, then renewed with `prompt=none` for the same account).
 */
export function webAuthIdentity({ clientId, scopes, area, flow, fetchFn = (u, i) => fetch(u, i), nowSeconds = () => Date.now() / 1000 }: WebAuthOptions): AuthProvider {
  const base = browserIdentity(fetchFn);

  async function cached(): Promise<WebAuthCache | null> {
    const value = (await area.get(WEB_AUTH_STORAGE_KEY))[WEB_AUTH_STORAGE_KEY] as WebAuthCache | undefined;
    return value?.token ? value : null;
  }

  const self: AuthProvider = {
    ...base,
    available: true,
    signInToken: (interactive) => self.accessToken(interactive),
    async invalidate(accessToken) {
      const last = await cached();
      if (last?.token === accessToken) await area.set({ [WEB_AUTH_STORAGE_KEY]: { ...last, expiresAt: 0 } });
    },
    async accessToken(interactive, extraScopes = []) {
      try {
        const last = await cached();
        const granted = last?.scopes ?? [...scopes];
        const covered = extraScopes.every((s) => granted.includes(s));
        if (last && covered && last.expiresAt - 60 > nowSeconds()) return last.token;
        // Ask for what was granted before plus what's needed now, so one token covers both.
        const wanted = [...new Set([...scopes, ...granted, ...extraScopes])];
        const url = new URL(GOOGLE_AUTH_URL);
        url.searchParams.set("client_id", clientId);
        url.searchParams.set("response_type", "token");
        url.searchParams.set("redirect_uri", flow.redirectUrl);
        url.searchParams.set("scope", wanted.join(" "));
        if (wanted.length > scopes.length) url.searchParams.set("include_granted_scopes", "true");
        if (last?.email) url.searchParams.set("login_hint", last.email);
        if (!interactive) url.searchParams.set("prompt", "none");
        const done = await flow.launch(url.toString(), interactive);
        if (!done) return null;
        const params = new URLSearchParams(new URL(done).hash.slice(1));
        const token = params.get("access_token");
        if (!token) return null; // error=interaction_required / access_denied: not signed in
        const expiresIn = Number(params.get("expires_in")) || 3600;
        const email = last?.email ?? (await base.profile(token)).email;
        await area.set({ [WEB_AUTH_STORAGE_KEY]: { token, expiresAt: nowSeconds() + expiresIn, email, scopes: wanted } satisfies WebAuthCache });
        return token;
      } catch {
        // Window closed, offline, or the browser refused the flow.
        return null;
      }
    },
  };
  return self;
}

/** launchWebAuthFlow from the browser, or null where it doesn't exist. */
export function browserWebAuthFlow(): WebAuthFlow | null {
  const identity = identityApi();
  if (!identity?.launchWebAuthFlow) return null;
  const launch = identity.launchWebAuthFlow.bind(identity);
  return {
    redirectUrl: identity.getRedirectURL(),
    launch: (url, interactive) => launch({ url, interactive }),
  };
}

const DRIVE_API = "https://www.googleapis.com/drive/v3/files";
const DRIVE_UPLOAD = "https://www.googleapis.com/upload/drive/v3/files";

/** The Drive app data folder. */
export function googleDrive(accessToken: string, fetchFn: FetchFn = (u, i) => fetch(u, i)): CloudStorage {
  const call = (url: string, init: RequestInit = {}) => cloudCall(fetchFn, "Google Drive", url, init, accessToken);
  return {
    name: "Google Drive",
    async find(name) {
      const q = new URLSearchParams({ spaces: "appDataFolder", q: `name = '${name.replace(/['\\]/g, "\\$&")}' and trashed = false`, fields: "files(id)", pageSize: "1" });
      const { files } = (await (await call(`${DRIVE_API}?${q}`)).json()) as { files?: { id: string }[] };
      return files?.[0] ? { id: files[0].id } : null;
    },
    async download(id) {
      return (await call(`${DRIVE_API}/${encodeURIComponent(id)}?alt=media`)).json();
    },
    async create(name, json) {
      const boundary = `tippani${crypto.randomUUID()}`;
      const body = [
        `--${boundary}`, "Content-Type: application/json; charset=UTF-8", "", JSON.stringify({ name, parents: ["appDataFolder"] }),
        `--${boundary}`, "Content-Type: application/json", "", JSON.stringify(json),
        `--${boundary}--`, "",
      ].join("\r\n");
      const res = await call(`${DRIVE_UPLOAD}?uploadType=multipart&fields=id`, { method: "POST", headers: { "Content-Type": `multipart/related; boundary=${boundary}` }, body });
      return { id: ((await res.json()) as { id: string }).id };
    },
    async update(id, json) {
      await call(`${DRIVE_UPLOAD}/${encodeURIComponent(id)}?uploadType=media`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(json) });
    },
  };
}
