// Microsoft (owner, 2026-12-09): work/school (Entra ID, any tenant) and personal accounts. Sign-in in a pop-up
// (launchWebAuthFlow) with the authorization code flow and PKCE; sync in the OneDrive app folder (Graph "approot",
// scope Files.ReadWrite.AppFolder). Plain REST, no MSAL: MSAL renews through iframes and localStorage, which a
// service worker doesn't have.
//
// The app is registered as a single-page app with the extension's redirect URL (https://<id>.chromiumapp.org/):
// the token endpoint only accepts the extension's cross-origin requests from that client type. Its refresh tokens
// last 24 hours; after that a silent pop-up (prompt=none) renews them from the user's Microsoft session.
import type { WebAuthFlow } from "../browser";
import type { KeyValueStore } from "../kv";
import { authorId, CloudAuthError, cloudCall, CloudError, type AuthProvider, type CloudStorage, type FetchFn, type Profile } from "./provider";

/** Sign-in scopes: an ID token with name and email (the license server's proof), and a refresh token. */
export const MICROSOFT_SCOPES = ["openid", "profile", "email", "offline_access"] as const;
/** Asked when the user turns sync on: the app's own OneDrive folder (Apps/<app name>), nothing else. */
export const ONEDRIVE_SCOPES = ["Files.ReadWrite.AppFolder"] as const;

/** Where the Microsoft sign-in keeps its tokens. */
export const MICROSOFT_AUTH_STORAGE_KEY = "microsoftAuth";

interface MicrosoftCache {
  accessToken: string;
  idToken: string;
  refreshToken: string | null;
  /** Epoch seconds, of the access token. */
  expiresAt: number;
  scopes: string[];
  /** preferred_username, the login hint for silent renewals. */
  username: string | null;
  /** A Conditional Access challenge to answer at the next interactive sign-in. */
  claims?: string;
  /** A silent renewal was answered "not signed in" (needsSignIn). */
  signedOut?: boolean;
}

export interface MicrosoftOptions {
  /** The app's Application (client) ID in Entra. */
  clientId: string;
  area: KeyValueStore;
  flow: WebAuthFlow;
  /** "common": work, school and personal accounts. */
  tenant?: string;
  fetchFn?: FetchFn;
  nowSeconds?: () => number;
  /** Random bytes, injectable for tests. */
  random?: (n: number) => Uint8Array;
}

const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** The claims of a JWT, unverified: only for reading our own ID token (the license server verifies it). */
export function jwtClaims(jwt: string): Record<string, unknown> {
  try {
    const part = jwt.split(".")[1] ?? "";
    const json = atob(part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "="));
    return JSON.parse(new TextDecoder().decode(Uint8Array.from(json, (c) => c.charCodeAt(0)))) as Record<string, unknown>;
  } catch {
    return {};
  }
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);

export function microsoftProvider({ clientId, area, flow, tenant = "common", fetchFn = (u, i) => fetch(u, i), nowSeconds = () => Date.now() / 1000, random = (n) => crypto.getRandomValues(new Uint8Array(n)) }: MicrosoftOptions): AuthProvider {
  const authority = `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0`;

  async function cached(): Promise<MicrosoftCache | null> {
    const value = (await area.get(MICROSOFT_AUTH_STORAGE_KEY))[MICROSOFT_AUTH_STORAGE_KEY] as MicrosoftCache | undefined;
    return value?.idToken ? value : null;
  }

  async function markSignedOut(last: MicrosoftCache) {
    await area.set({ [MICROSOFT_AUTH_STORAGE_KEY]: { ...last, signedOut: true } });
  }

  /** Redeem a code or refresh token; the new cache, or null if Microsoft refused. */
  async function redeem(params: Record<string, string>, scopes: string[], last: MicrosoftCache | null): Promise<MicrosoftCache | null> {
    const res = await fetchFn(`${authority}/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: clientId, scope: scopes.join(" "), ...params }),
    });
    if (!res.ok) return null; // invalid_grant (expired, revoked, consent needed): sign in again
    const body = (await res.json()) as { access_token?: string; id_token?: string; refresh_token?: string; expires_in?: number; scope?: string };
    if (!body.access_token) return null;
    const idToken = body.id_token ?? last?.idToken;
    if (!idToken) return null;
    const next: MicrosoftCache = {
      accessToken: body.access_token,
      idToken,
      refreshToken: body.refresh_token ?? last?.refreshToken ?? null,
      expiresAt: nowSeconds() + (Number(body.expires_in) || 3600),
      scopes,
      username: str(jwtClaims(idToken).preferred_username) ?? last?.username ?? null,
    };
    await area.set({ [MICROSOFT_AUTH_STORAGE_KEY]: next });
    return next;
  }

  /** The pop-up: interactive shows Microsoft's sign-in or consent; silent (prompt=none) uses its session. */
  async function authorize(scopes: string[], interactive: boolean, last: MicrosoftCache | null): Promise<MicrosoftCache | null> {
    const verifier = base64url(random(32));
    const challenge = base64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
    const state = base64url(random(16));
    const url = new URL(`${authority}/authorize`);
    url.searchParams.set("client_id", clientId);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("redirect_uri", flow.redirectUrl);
    url.searchParams.set("response_mode", "query");
    url.searchParams.set("scope", scopes.join(" "));
    url.searchParams.set("code_challenge", challenge);
    url.searchParams.set("code_challenge_method", "S256");
    url.searchParams.set("state", state);
    if (last?.username) url.searchParams.set("login_hint", last.username);
    // Interactive: the account picker (hint preselected), so the user can pick another account. Silent: no screen.
    url.searchParams.set("prompt", interactive ? "select_account" : "none");
    if (interactive && last?.claims) url.searchParams.set("claims", last.claims);
    const done = await flow.launch(url.toString(), interactive);
    if (!done) return null;
    const back = new URL(done).searchParams;
    // error=interaction_required / login_required / consent_required: Microsoft says the user must act.
    if (!interactive && last && back.get("error")) await markSignedOut(last);
    const code = back.get("code");
    if (!code || back.get("state") !== state) return null; // error=interaction_required / access_denied, or not ours
    return redeem({ grant_type: "authorization_code", code, redirect_uri: flow.redirectUrl, code_verifier: verifier }, scopes, last);
  }

  /** A cache that covers `extraScopes`, renewing as quietly as possible. */
  async function session(interactive: boolean, extraScopes: readonly string[]): Promise<MicrosoftCache | null> {
    try {
      const last = await cached();
      const granted = last?.scopes ?? [...MICROSOFT_SCOPES];
      const covered = extraScopes.every((s) => granted.includes(s));
      const wanted = [...new Set([...MICROSOFT_SCOPES, ...granted, ...extraScopes])];
      if (last && covered && !last.claims) {
        if (last.expiresAt - 60 > nowSeconds()) return last;
        const renewed = last.refreshToken ? await redeem({ grant_type: "refresh_token", refresh_token: last.refreshToken }, wanted, last) : null;
        if (renewed) return renewed;
      }
      // Not signed in, a new scope, a claims challenge, or the refresh token ran out: the pop-up.
      if (last && !last.claims) {
        const silent = await authorize(wanted, false, last);
        if (silent || !interactive) return silent;
      }
      // Conditional Access wants more (MFA, a compliant device): only the user can answer it.
      if (last?.claims && !interactive) await markSignedOut(last);
      return interactive ? await authorize(wanted, true, last) : null;
    } catch {
      // Window closed, offline, or the browser refused the flow.
      return null;
    }
  }

  return {
    id: "microsoft",
    available: true,
    storageScopes: ONEDRIVE_SCOPES,
    // The license server checks the ID token (issued to this app); it lasts an hour, renewed with the access token.
    signInToken: async (interactive) => (await session(interactive, []))?.idToken ?? null,
    accessToken: async (interactive, extraScopes = []) => (await session(interactive, extraScopes))?.accessToken ?? null,
    async chooseAccount() {
      try {
        // Only the sign-in scopes: another account may not have allowed OneDrive yet (sync asks when it needs it).
        return (await authorize([...MICROSOFT_SCOPES], true, await cached()))?.idToken ?? null;
      } catch {
        return null; // window closed, offline
      }
    },
    signOut: () => area.set({ [MICROSOFT_AUTH_STORAGE_KEY]: null }),
    needsSignIn: async () => Boolean((await cached())?.signedOut),
    async profile(idToken): Promise<Profile> {
      const c = jwtClaims(idToken);
      const email = str(c.email) ?? str(c.preferred_username);
      const tid = str(c.tid), oid = str(c.oid);
      return {
        email: email?.includes("@") ? email : null,
        name: str(c.name)?.slice(0, 100) ?? null,
        // oid is per tenant; tid:oid is the account everywhere. Personal accounts share one tid.
        id: tid && oid ? await authorId("microsoft", `${tid}:${oid}`) : null,
        // As the license server names Microsoft users.
        userId: tid && oid ? `microsoft:${tid}:${oid}` : null,
      };
    },
    async invalidate(token) {
      const last = await cached();
      if (last && (last.accessToken === token || last.idToken === token)) await area.set({ [MICROSOFT_AUTH_STORAGE_KEY]: { ...last, expiresAt: 0 } });
    },
    storage: (accessToken) => oneDrive(accessToken, fetchFn, async (claims) => {
      // Conditional Access wants more (MFA, a compliant device): the next interactive sign-in answers it.
      const last = await cached();
      if (last) await area.set({ [MICROSOFT_AUTH_STORAGE_KEY]: { ...last, claims } });
    }),
  };
}

const GRAPH_APP_FOLDER = "https://graph.microsoft.com/v1.0/me/drive/special/approot";
const GRAPH_ITEMS = "https://graph.microsoft.com/v1.0/me/drive/items";

/**
 * The OneDrive app folder. `onClaims`: called with a Conditional Access challenge before the CloudAuthError is thrown.
 * ponytail: simple upload, which Graph caps at 250 MB (4 MB on some accounts); an upload session if files get there.
 */
export function oneDrive(accessToken: string, fetchFn: FetchFn = (u, i) => fetch(u, i), onClaims?: (claims: string) => Promise<void>): CloudStorage {
  const call = async (url: string, init: RequestInit = {}) => {
    try {
      return await cloudCall(fetchFn, "OneDrive", url, init, accessToken);
    } catch (e) {
      if (e instanceof CloudAuthError && e.claims) await onClaims?.(e.claims);
      throw e;
    }
  };
  const put = async (url: string, json: unknown) =>
    (await (await call(url, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(json) })).json()) as { id: string };
  const path = (name: string) => `${GRAPH_APP_FOLDER}:/${encodeURIComponent(name)}`;
  return {
    name: "OneDrive",
    async find(name) {
      try {
        const { id } = (await (await call(`${path(name)}?$select=id`)).json()) as { id: string };
        return { id };
      } catch (e) {
        if (e instanceof CloudError && e.status === 404) return null;
        throw e;
      }
    },
    async download(id) {
      return (await call(`${GRAPH_ITEMS}/${encodeURIComponent(id)}/content`)).json();
    },
    async create(name, json) {
      return { id: (await put(`${path(name)}:/content`, json)).id };
    },
    async update(id, json) {
      await put(`${GRAPH_ITEMS}/${encodeURIComponent(id)}/content`, json);
    },
  };
}
