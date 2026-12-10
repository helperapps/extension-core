import { expect, test } from "bun:test";
import type { WebAuthFlow } from "../../src/browser";
import type { KeyValueStore } from "../../src/kv";
import { jwtClaims, MICROSOFT_AUTH_STORAGE_KEY, microsoftProvider, oneDrive } from "../../src/cloud/microsoft";
import { authorId, CloudAuthError } from "../../src/cloud/provider";

const REDIRECT = "https://abc.chromiumapp.org/";
const b64url = (s: string) => btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const jwt = (claims: object) => `h.${b64url(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(claims))))}.sig`; // UTF-8, as JWTs are
const ID = jwt({ name: "Ada Lovelace", preferred_username: "ada@contoso.com", tid: "t1", oid: "o1", aud: "client" });

function memory(): KeyValueStore & { data: Record<string, unknown> } {
  const data: Record<string, unknown> = {};
  return { data, get: async (k) => ({ [k]: data[k] }), set: async (i) => void Object.assign(data, i) };
}

/** A fake Microsoft: the pop-up answers with a code (or an error when silent and `session` is off). */
function setup({ session = true } = {}) {
  const area = memory();
  const launches: URL[] = [];
  const tokenCalls: URLSearchParams[] = [];
  let now = 1000;
  let refreshOk = true;
  let challenge: string | null = null;
  const flow: WebAuthFlow = {
    redirectUrl: REDIRECT,
    async launch(url, interactive) {
      const u = new URL(url);
      launches.push(u);
      const state = u.searchParams.get("state");
      if (!interactive && !session) return `${REDIRECT}?error=interaction_required&state=${state}`;
      return `${REDIRECT}?code=CODE${launches.length}&state=${state}`;
    },
  };
  const fetchFn = async (url: string, init?: RequestInit) => {
    if (url.startsWith("https://graph.microsoft.com/")) {
      return challenge ? new Response("", { status: 401, headers: { "WWW-Authenticate": `Bearer error="insufficient_claims", claims="${btoa(challenge)}"` } }) : Response.json({ id: "ITEM" });
    }
    const body = new URLSearchParams(String(init?.body));
    tokenCalls.push(body);
    if (body.get("grant_type") === "refresh_token" && !refreshOk) return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
    return Response.json({ access_token: `AT${tokenCalls.length}`, id_token: ID, refresh_token: `RT${tokenCalls.length}`, expires_in: 3600 });
  };
  const p = microsoftProvider({ clientId: "client", area, flow, fetchFn, nowSeconds: () => now });
  return { p, area, launches, tokenCalls, tick: (s: number) => (now += s), failRefresh: () => (refreshOk = false), challenge: (c: string | null) => (challenge = c) };
}

test("sign-in: PKCE code flow in a pop-up, the ID token is the sign-in token", async () => {
  const { p, launches, tokenCalls } = setup();
  expect(await p.signInToken(false)).toBeNull(); // never signed in: no silent pop-up
  expect(launches).toHaveLength(0);
  expect(await p.signInToken(true)).toBe(ID);
  const u = launches[0]!;
  expect(u.origin + u.pathname).toBe("https://login.microsoftonline.com/common/oauth2/v2.0/authorize");
  expect(u.searchParams.get("response_type")).toBe("code");
  expect(u.searchParams.get("code_challenge_method")).toBe("S256");
  expect(u.searchParams.get("scope")).toBe("openid profile email offline_access");
  expect(u.searchParams.get("prompt")).toBe("select_account"); // the picker: another account can be chosen
  expect(tokenCalls[0]!.get("code_verifier")).toBeTruthy();
  expect(tokenCalls[0]!.get("code")).toBe("CODE1");
  // The challenge is the verifier's SHA-256.
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(tokenCalls[0]!.get("code_verifier")!)));
  expect(u.searchParams.get("code_challenge")).toBe(b64url(String.fromCharCode(...digest)));
});

test("tokens are cached, then refreshed; a dead refresh token falls back to a silent pop-up", async () => {
  const { p, launches, tokenCalls, tick, failRefresh } = setup();
  await p.signInToken(true);
  expect(await p.accessToken(false)).toBe("AT1");
  tick(3600);
  expect(await p.accessToken(false)).toBe("AT2");
  expect(tokenCalls[1]!.get("grant_type")).toBe("refresh_token");
  expect(launches).toHaveLength(1);
  tick(3600);
  failRefresh();
  expect(await p.accessToken(false)).toBe("AT4");
  expect(launches[1]!.searchParams.get("prompt")).toBe("none");
  expect(launches[1]!.searchParams.get("login_hint")).toBe("ada@contoso.com");
});

test("OneDrive access is asked only when wanted, and silently returns null until granted", async () => {
  const { p, launches } = setup({ session: false });
  await p.signInToken(true);
  expect(await p.accessToken(false, p.storageScopes)).toBeNull();
  expect(await p.accessToken(true, p.storageScopes)).toBeTruthy();
  expect(launches.at(-1)!.searchParams.get("scope")).toBe("openid profile email offline_access Files.ReadWrite.AppFolder");
  expect(await p.accessToken(false, p.storageScopes)).toBeTruthy();
});

test("profile from the ID token; the author id hashes tid:oid", async () => {
  const { p } = setup();
  expect(await p.profile(ID)).toEqual({ email: "ada@contoso.com", name: "Ada Lovelace", id: await authorId("microsoft", "t1:o1"), userId: "microsoft:t1:o1" });
  expect(await p.profile("garbage")).toEqual({ email: null, name: null, id: null, userId: null });
  expect(jwtClaims(jwt({ name: "Zoë" })).name).toBe("Zoë");
});

test("a Conditional Access challenge from OneDrive goes to the next interactive sign-in", async () => {
  const { p, launches, challenge } = setup();
  const token = (await p.accessToken(true))!;
  const claims = '{"access_token":{"acrs":{"essential":true,"value":"c1"}}}';
  challenge(claims);
  const err = await p.storage(token).find("x").catch((e: CloudAuthError) => e);
  expect(err).toBeInstanceOf(CloudAuthError);
  expect((err as CloudAuthError).claims).toBe(claims);
  expect(await p.accessToken(false)).toBeNull(); // the challenge needs the user
  await p.accessToken(true);
  expect(launches.at(-1)!.searchParams.get("claims")).toBe(claims);
  challenge(null);
  expect(await p.storage((await p.accessToken(false))!).find("x")).toEqual({ id: "ITEM" }); // answered
});

test("OneDrive: app folder by path, 404 is no file, uploads are PUTs", async () => {
  const calls: { url: string; method: string; auth: string | null }[] = [];
  const d = oneDrive("TOKEN", async (url, init) => {
    calls.push({ url, method: init?.method ?? "GET", auth: new Headers(init?.headers).get("Authorization") });
    if (url.includes("missing")) return Response.json({ error: { message: "Item not found" } }, { status: 404 });
    if (url.endsWith("/content") && (init?.method ?? "GET") === "GET") return Response.json({ v: 1 });
    return Response.json({ id: "ITEM" });
  });
  expect(await d.find("missing.json")).toBeNull();
  expect(await d.find("sync.json")).toEqual({ id: "ITEM" });
  expect(await d.download("ITEM")).toEqual({ v: 1 });
  expect(await d.create("sync.json", { v: 1 })).toEqual({ id: "ITEM" });
  await d.update("ITEM", { v: 2 });
  expect(calls.map((c) => `${c.method} ${c.url.replace("https://graph.microsoft.com/v1.0/me/drive", "")}`)).toEqual([
    "GET /special/approot:/missing.json?$select=id",
    "GET /special/approot:/sync.json?$select=id",
    "GET /items/ITEM/content",
    "PUT /special/approot:/sync.json:/content",
    "PUT /items/ITEM/content",
  ]);
  expect(calls.every((c) => c.auth === "Bearer TOKEN")).toBe(true);
  await expect(oneDrive("T", async () => Response.json({ error: { message: "Quota" } }, { status: 507 })).find("x")).rejects.toThrow("OneDrive: Quota");
});

test("needsSignIn: set when Microsoft answers a silent renewal with an error or wants Conditional Access; a sign-in clears it", async () => {
  const s = setup({ session: false });
  expect(await s.p.signInToken(true)).toBe(ID);
  expect(await s.p.needsSignIn()).toBe(false);
  s.tick(3600);
  s.failRefresh();
  expect(await s.p.signInToken(false)).toBeNull(); // refresh refused, silent pop-up says interaction_required
  expect(await s.p.needsSignIn()).toBe(true);
  expect(await s.p.signInToken(true)).toBe(ID);
  expect(await s.p.needsSignIn()).toBe(false);

  const c = setup();
  const token = (await c.p.accessToken(true))!;
  c.challenge('{"access_token":{}}');
  await c.p.storage(token).find("x").catch(() => {});
  expect(await c.p.accessToken(false)).toBeNull(); // only the user can answer it
  expect(await c.p.needsSignIn()).toBe(true);
});

test("chooseAccount: the picker even when signed in; signOut forgets the tokens, so silent calls ask nobody", async () => {
  const { p, area, launches } = setup();
  await p.signInToken(true);
  expect(await p.chooseAccount()).toBe(ID);
  expect(launches).toHaveLength(2);
  expect(launches[1]!.searchParams.get("prompt")).toBe("select_account");
  expect(launches[1]!.searchParams.get("scope")).toBe("openid profile email offline_access");
  await p.signOut();
  expect(area.data[MICROSOFT_AUTH_STORAGE_KEY]).toBeNull();
  expect(await p.accessToken(false)).toBeNull();
  expect(launches).toHaveLength(2);
});
