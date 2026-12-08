// The extension APIs this library uses, typed by what it needs, so it doesn't depend on a framework (WXT) or
// @types/chrome. `browser` in Firefox-style builds, `chrome` in Chromium (as @wxt-dev/browser picks).

export interface IdentityApi {
  getAuthToken?(details: { interactive: boolean; scopes?: string[] }): Promise<{ token?: string } | undefined>;
  removeCachedAuthToken?(details: { token: string }): Promise<void>;
  launchWebAuthFlow?(details: { url: string; interactive: boolean }): Promise<string | undefined>;
  getRedirectURL(path?: string): string;
}

/** chrome.identity, or undefined outside an extension (tests, web pages) or without the `identity` permission. */
export function identityApi(): IdentityApi | undefined {
  const g = globalThis as { browser?: { runtime?: { id?: string }; identity?: IdentityApi }; chrome?: { identity?: IdentityApi } };
  return (g.browser?.runtime?.id ? g.browser : g.chrome)?.identity;
}

/** The browser's pop-up auth flow, injectable for tests. */
export interface WebAuthFlow {
  redirectUrl: string;
  /** The final redirect URL (with the token in its fragment), or undefined if it didn't finish. */
  launch(url: string, interactive: boolean): Promise<string | undefined>;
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
