// The extension APIs this library uses, typed by what it needs, so it doesn't depend on a framework (WXT) or
// @types/chrome. `browser` in Firefox-style builds, `chrome` in Chromium (as @wxt-dev/browser picks).

export interface IdentityApi {
  getAuthToken?(details: { interactive: boolean; scopes?: string[] }): Promise<{ token?: string } | undefined>;
  removeCachedAuthToken?(details: { token: string }): Promise<void>;
  launchWebAuthFlow?(details: { url: string; interactive: boolean; abortOnLoadForNonInteractive?: boolean; timeoutMsForNonInteractive?: number }): Promise<string | undefined>;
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

/**
 * How long a silent (hidden) flow may run. It must outlast redirects that a provider makes with JavaScript after
 * the page loads (Microsoft personal accounts go through login.live.com), which the browser's default would cut off.
 */
export const SILENT_FLOW_TIMEOUT_MS = 15_000;

/** launchWebAuthFlow from the browser, or null where it doesn't exist. */
export function browserWebAuthFlow(): WebAuthFlow | null {
  const identity = identityApi();
  if (!identity?.launchWebAuthFlow) return null;
  const launch = identity.launchWebAuthFlow.bind(identity);
  return {
    redirectUrl: identity.getRedirectURL(),
    launch: (url, interactive) =>
      launch(interactive ? { url, interactive } : { url, interactive, abortOnLoadForNonInteractive: false, timeoutMsForNonInteractive: SILENT_FLOW_TIMEOUT_MS }),
  };
}

/** The shared sign-in window's size (the design's 440 × 640). */
export const SIGN_IN_WINDOW = { width: 440, height: 640 } as const;

interface WindowsApi {
  create(details: { url: string; type: "popup"; width: number; height: number; focused: boolean }): Promise<{ id?: number } | undefined>;
  update(id: number, details: { focused: boolean }): Promise<unknown>;
  get(id: number): Promise<unknown>;
  onRemoved: { addListener(fn: (id: number) => void): void; removeListener(fn: (id: number) => void): void };
}

// shortcut: remembered per page, so two different pages can each open one; find it with windows.getAll if that bites.
let openWindow: { id: number; closed: Promise<void> } | null = null;

/**
 * Opens the app's sign-in page (`path`, an extension page that renders SignInPage) in a pop-up window, or focuses
 * the one already open. Resolves when that window closes: after a sign-in, or when the user closes it. A pop-up
 * rather than the toolbar popup itself, which closes as soon as the provider's window takes focus.
 */
export async function openSignInWindow(path = "/signin.html"): Promise<void> {
  const g = globalThis as { browser?: { runtime?: { id?: string; getURL(p: string): string }; windows?: WindowsApi }; chrome?: { runtime: { getURL(p: string): string }; windows: WindowsApi } };
  const api = g.browser?.runtime?.id ? g.browser : g.chrome;
  const windows = api?.windows;
  if (!api?.runtime || !windows) throw new Error("Sign-in needs the extension's windows API.");
  if (openWindow && (await windows.get(openWindow.id).then(() => true, () => false))) {
    await windows.update(openWindow.id, { focused: true });
    return openWindow.closed;
  }
  const created = await windows.create({ url: api.runtime.getURL(path), type: "popup", focused: true, ...SIGN_IN_WINDOW });
  const id = created?.id;
  if (id === undefined) return;
  const closed = new Promise<void>((resolve) => {
    const gone = (removed: number) => {
      if (removed !== id) return;
      windows.onRemoved.removeListener(gone);
      if (openWindow?.id === id) openWindow = null;
      resolve();
    };
    windows.onRemoved.addListener(gone);
  });
  openWindow = { id, closed };
  return closed;
}
