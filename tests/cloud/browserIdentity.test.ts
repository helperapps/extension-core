import { afterEach, expect, mock, test } from "bun:test";
import { browserIdentity, DRIVE_SCOPES, GOOGLE_SCOPES, USERINFO_URL } from "../../src/cloud/google";

const g = globalThis as { chrome?: unknown };
afterEach(() => { delete g.chrome; });

test("token from the Chrome profile; null when signed out or declined; unavailable without chrome.identity", async () => {
  const getAuthToken = mock(async (_o: { interactive: boolean; scopes?: string[] }) => ({ token: "tok" }));
  g.chrome = { identity: { getAuthToken, getRedirectURL: () => "" } };
  const id = browserIdentity();
  expect(id.available).toBe(true);
  expect(await id.signInToken(true)).toBe("tok");
  expect(getAuthToken).toHaveBeenLastCalledWith({ interactive: true }); // the manifest's scopes
  await id.accessToken(false, id.storageScopes);
  expect(getAuthToken).toHaveBeenLastCalledWith({ interactive: false, scopes: [...GOOGLE_SCOPES, ...DRIVE_SCOPES] });
  getAuthToken.mockRejectedValueOnce(new Error("The user is not signed in."));
  expect(await id.accessToken(false)).toBeNull();
  delete g.chrome;
  const none = browserIdentity();
  expect(none.available).toBe(false);
  expect(await none.accessToken(true)).toBeNull();
});

test("profile reads Google's userinfo with the token; best effort", async () => {
  const fetchFn = mock(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ email: "me@example.com", name: "Me" })));
  expect(await browserIdentity(fetchFn).profile("tok")).toMatchObject({ email: "me@example.com", name: "Me" });
  expect(fetchFn).toHaveBeenCalledWith(USERINFO_URL, { headers: { Authorization: "Bearer tok" } });
  expect((await browserIdentity(async () => new Response("", { status: 401 })).profile("t")).email).toBeNull();
  expect((await browserIdentity(async () => new Response(JSON.stringify({ email: 5 }))).profile("t")).email).toBeNull();
  expect((await browserIdentity(async () => Promise.reject(new Error("offline"))).profile("t")).email).toBeNull();
});

test("browserWebAuthFlow: silent flows may follow script redirects for a while; interactive ones are left as they are", async () => {
  const { browserWebAuthFlow, SILENT_FLOW_TIMEOUT_MS } = await import("../../src/browser");
  const launchWebAuthFlow = mock(async (_d: object) => "https://x.chromiumapp.org/#ok");
  g.chrome = { identity: { launchWebAuthFlow, getRedirectURL: () => "https://x.chromiumapp.org/" } };
  const flow = browserWebAuthFlow()!;
  await flow.launch("https://idp/a", false);
  expect(launchWebAuthFlow).toHaveBeenLastCalledWith({ url: "https://idp/a", interactive: false, abortOnLoadForNonInteractive: false, timeoutMsForNonInteractive: SILENT_FLOW_TIMEOUT_MS });
  await flow.launch("https://idp/b", true);
  expect(launchWebAuthFlow).toHaveBeenLastCalledWith({ url: "https://idp/b", interactive: true });
  expect(await browserIdentity().needsSignIn()).toBe(false); // Chrome's own sign-in tells the user itself
});
