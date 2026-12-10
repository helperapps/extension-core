import { expect, mock, test } from "bun:test";
import type { WebAuthFlow } from "../../src/browser";
import { WEB_AUTH_STORAGE_KEY, webAuthIdentity } from "../../src/cloud/google";
import { authorId } from "../../src/cloud/provider";

class MemoryArea { data: Record<string, unknown> = {}; async get(k: string) { return { [k]: this.data[k] }; } async set(items: Record<string, unknown>) { Object.assign(this.data, items); } }
const userinfo = async () => new Response(JSON.stringify({ email: "me@example.com", name: " Asha Rao ", sub: "1234" }));

function setup(redirect: string | undefined) {
  const area = new MemoryArea();
  const flow: WebAuthFlow & { launch: ReturnType<typeof mock> } = { redirectUrl: "https://ext.chromiumapp.org/", launch: mock(async () => redirect) };
  let now = 1_000;
  const id = webAuthIdentity({ clientId: "client-1", scopes: ["email", "drive"], area, flow, fetchFn: userinfo, nowSeconds: () => now });
  return { area, flow, id, tick: (s: number) => (now += s) };
}

test("Edge pop-up sign-in: token from the redirect, cached for its hour, then renewed silently for the same account", async () => {
  const { area, flow, id, tick } = setup("https://ext.chromiumapp.org/#access_token=T1&expires_in=3600");
  expect(await id.accessToken(true)).toBe("T1");
  const url = new URL(flow.launch.mock.calls[0]![0] as string);
  expect([url.searchParams.get("client_id"), url.searchParams.get("scope"), url.searchParams.get("prompt")]).toEqual(["client-1", "email drive", "select_account"]); // the chooser: another account can be picked
  expect(area.data[WEB_AUTH_STORAGE_KEY]).toMatchObject({ token: "T1", email: "me@example.com" });

  expect(await id.accessToken(false)).toBe("T1"); // cached
  expect(flow.launch).toHaveBeenCalledTimes(1);

  tick(3600);
  await id.accessToken(false);
  const silent = new URL(flow.launch.mock.calls[1]![0] as string);
  expect([silent.searchParams.get("prompt"), silent.searchParams.get("login_hint")]).toEqual(["none", "me@example.com"]);
});

test("declined, not signed in, or window closed: null, nothing cached", async () => {
  for (const redirect of [undefined, "https://ext.chromiumapp.org/#error=access_denied"]) {
    const { area, id } = setup(redirect);
    expect(await id.accessToken(true)).toBeNull();
    expect(area.data[WEB_AUTH_STORAGE_KEY]).toBeUndefined();
  }
});

test("profile: email and trimmed name from userinfo; nulls when Google refuses", async () => {
  const { id } = setup(undefined);
  const p = await id.profile("T");
  expect({ ...p, id: undefined }).toEqual({ email: "me@example.com", name: "Asha Rao", id: undefined, userId: "1234" }); // userId: as the license server names the account
  expect(p.id).toMatch(/^urn:tippani:google:[0-9a-f]{64}$/); // a hash: Google's id itself never appears
  expect(p.id).not.toContain("1234");
  expect(p.id).toBe(await authorId("google", "1234")); // stable: the same on every device
  const refused = webAuthIdentity({ clientId: "c", scopes: [], area: new MemoryArea(), flow: { redirectUrl: "", launch: async () => undefined }, fetchFn: async () => new Response("", { status: 401 }) });
  expect(await refused.profile("T")).toEqual({ email: null, name: null });
});

test("Drive is asked only when needed: a sign-in token doesn't cover it; asking adds it to the same token", async () => {
  const { area, flow, id } = setup("https://ext.chromiumapp.org/#access_token=T1&expires_in=3600");
  expect(await id.accessToken(true)).toBe("T1"); // sign-in: the base scopes only
  expect(new URL(flow.launch.mock.calls[0]![0] as string).searchParams.get("include_granted_scopes")).toBeNull();

  flow.launch.mockResolvedValueOnce("https://ext.chromiumapp.org/#access_token=T2&expires_in=3600");
  expect(await id.accessToken(true, ["drive.appdata"])).toBe("T2"); // the cached T1 lacks Drive: Google is asked
  const asked = new URL(flow.launch.mock.calls[1]![0] as string);
  expect([asked.searchParams.get("scope"), asked.searchParams.get("include_granted_scopes")]).toEqual(["email drive drive.appdata", "true"]);
  expect(area.data[WEB_AUTH_STORAGE_KEY]).toMatchObject({ token: "T2", scopes: ["email", "drive", "drive.appdata"] });

  expect(await id.accessToken(false, ["drive.appdata"])).toBe("T2"); // now cached with Drive
  expect(await id.accessToken(false)).toBe("T2"); // and it serves sign-in too
  expect(flow.launch).toHaveBeenCalledTimes(2);
});

test("an app's own storage key for the pop-up's cache", async () => {
  const area = new MemoryArea();
  const flow: WebAuthFlow = { redirectUrl: "https://ext.chromiumapp.org/", launch: async () => "https://ext.chromiumapp.org/#access_token=T1&expires_in=3600" };
  const id = webAuthIdentity({ clientId: "c", scopes: ["email"], area, flow, fetchFn: userinfo, nowSeconds: () => 1000, storageKey: "hoplink.googleAuth" });
  expect(await id.accessToken(true)).toBe("T1");
  expect(area.data["hoplink.googleAuth"]).toMatchObject({ token: "T1" });
  expect(area.data[WEB_AUTH_STORAGE_KEY]).toBeUndefined();
});

test("needsSignIn: set when Google answers a silent renewal with an error; not when offline or never signed in; a token clears it", async () => {
  const { flow, id, tick } = setup("https://ext.chromiumapp.org/#access_token=T1&expires_in=3600");
  expect(await id.accessToken(true)).toBe("T1");
  tick(3600);
  flow.launch.mockRejectedValueOnce(new Error("timed out")); // offline / timeout: says nothing about the session
  expect(await id.accessToken(false)).toBeNull();
  expect(await id.needsSignIn()).toBe(false);
  flow.launch.mockResolvedValueOnce("https://ext.chromiumapp.org/#error=interaction_required");
  expect(await id.accessToken(false)).toBeNull();
  expect(await id.needsSignIn()).toBe(true);
  expect(await id.accessToken(true)).toBe("T1"); // signing in again (a click)
  expect(await id.needsSignIn()).toBe(false);

  const fresh = setup("https://ext.chromiumapp.org/#error=interaction_required");
  expect(await fresh.id.accessToken(false)).toBeNull();
  expect(await fresh.id.needsSignIn()).toBe(false); // never signed in: nothing to tell
});

test("never signed in on this device: a silent call never asks Google (no sign-in unasked)", async () => {
  const { flow, id } = setup("https://ext.chromiumapp.org/#access_token=T1&expires_in=3600");
  expect(await id.accessToken(false)).toBeNull();
  expect(await id.signInToken(false)).toBeNull();
  expect(flow.launch).not.toHaveBeenCalled();
});

test("chooseAccount: the chooser even with a cached token; the new account replaces the old", async () => {
  const { area, flow, id } = setup("https://ext.chromiumapp.org/#access_token=T1&expires_in=3600");
  await id.accessToken(true);
  flow.launch.mockResolvedValueOnce("https://ext.chromiumapp.org/#access_token=T2&expires_in=3600&scope=email%20drive%20drive.appdata");
  expect(await id.chooseAccount()).toBe("T2");
  const url = new URL(flow.launch.mock.calls[1]![0] as string);
  expect([url.searchParams.get("prompt"), url.searchParams.get("include_granted_scopes")]).toEqual(["select_account", "true"]);
  expect(area.data[WEB_AUTH_STORAGE_KEY]).toMatchObject({ token: "T2", scopes: ["email", "drive", "drive.appdata"] });
});

test("signOut: the cache goes, so silent calls give null and ask nobody", async () => {
  const { area, flow, id } = setup("https://ext.chromiumapp.org/#access_token=T1&expires_in=3600");
  await id.accessToken(true);
  await id.signOut();
  expect(area.data[WEB_AUTH_STORAGE_KEY]).toBeNull();
  expect(await id.accessToken(false)).toBeNull();
  expect(await id.needsSignIn()).toBe(false);
  expect(flow.launch).toHaveBeenCalledTimes(1);
});
