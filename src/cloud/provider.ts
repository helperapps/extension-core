// The two jobs an account provider does for an extension, behind one interface each, so Google and Microsoft are
// interchangeable (owner, 2026-12-09): sign the user in (for Pro's license and the author line) and hold the sync
// file in the user's own storage. google.ts and microsoft.ts implement both.

export type ProviderId = "google" | "microsoft";

export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

/**
 * Who is signed in. `id`: a stable, pseudonymous author id (a hash of the provider's account id), the same on every
 * device; the provider's own id never leaves the browser.
 */
export interface Profile {
  email: string | null;
  name: string | null;
  id?: string | null;
  /**
   * The provider's account id as the license server names it (the license token's `userId`): Google's `sub`, or
   * `microsoft:<tid>:<oid>`. Kept in the browser, to notice a sign-in with another account than the license's.
   */
  userId?: string | null;
}

export interface AuthProvider {
  readonly id: ProviderId;
  /** False when this build has no app registered with the provider: it can't sign in. */
  readonly available: boolean;
  /** What sync's storage needs beyond sign-in; asked when the user turns sync on. */
  readonly storageScopes: readonly string[];
  /**
   * Proof of who the user is, for the license server (Google: an access token with the sign-in scopes; Microsoft:
   * an ID token issued to the extension's app). Null when not signed in. `interactive` may show the provider's sign-in or
   * consent: only from a click.
   */
  signInToken(interactive: boolean): Promise<string | null>;
  /**
   * The provider's account picker, always (call from a click): the user picks which account, even when a token is
   * cached. Replaces the cached sign-in. The sign-in token, or null when it didn't finish.
   */
  chooseAccount(): Promise<string | null>;
  /** Forget this provider's tokens on this device: silent calls give null until the user signs in again. */
  signOut(): Promise<void>;
  /** An access token with the sign-in scopes plus `extraScopes` (e.g. storageScopes); silently: null unless granted. */
  accessToken(interactive: boolean, extraScopes?: readonly string[]): Promise<string | null>;
  /** The account behind a signInToken; each field null when the provider doesn't say. */
  profile(signInToken: string): Promise<Profile>;
  /**
   * True when the user had signed in and the provider has since said, in a silent renewal, that they no longer are
   * (signed out, consent withdrawn, MFA or another account wanted). Offline or a timeout never sets it; a token
   * clears it. The app tells the user; signing in again needs a click.
   */
  needsSignIn(): Promise<boolean>;
  /** Forget a token the provider refused (expired or revoked), so the next call gets a fresh one. */
  invalidate(token: string): Promise<void>;
  /** The user's storage for the sync file, with an accessToken that has storageScopes. */
  storage(accessToken: string): CloudStorage;
}

/** A private app folder in the user's own cloud storage, holding the extension's files by name. */
export interface CloudStorage {
  /** For messages: "Google Drive", "OneDrive". */
  readonly name: string;
  /** The file with this name, or null. */
  find(name: string): Promise<{ id: string } | null>;
  download(id: string): Promise<unknown>;
  create(name: string, json: unknown): Promise<{ id: string }>;
  update(id: string, json: unknown): Promise<void>;
}

/**
 * The storage refused the token (expired or revoked): sign in again. `claims`: a Conditional Access challenge
 * (Microsoft), JSON to pass to the next interactive sign-in.
 */
export class CloudAuthError extends Error {
  override name = "CloudAuthError";
  constructor(message: string, readonly claims?: string) { super(message); }
}

/** The decoded `claims` of a `WWW-Authenticate: Bearer ..., claims="<base64>"` header, if any. */
export function claimsChallenge(header: string | null): string | undefined {
  const b64 = header?.match(/claims="([^"]+)"/)?.[1];
  if (!b64) return undefined;
  try { return atob(b64); } catch { return undefined; }
}
/** The storage answered with an error, or couldn't be reached (status 0). */
export class CloudError extends Error {
  override name = "CloudError";
  constructor(message: string, readonly status: number) { super(message); }
}

/** urn:tippani:<provider>:<sha-256 of "tippani:" + the provider's account id, hex>. */
export async function authorId(provider: ProviderId, accountId: string): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`tippani:${accountId}`));
  return `urn:tippani:${provider}:${[...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** A fetch that reports a network failure as CloudError status 0 and a 401 as CloudAuthError. */
export async function cloudCall(fetchFn: FetchFn, service: string, url: string, init: RequestInit, accessToken: string): Promise<Response> {
  let res: Response;
  try {
    res = await fetchFn(url, { ...init, headers: { ...init.headers, Authorization: `Bearer ${accessToken}` } });
  } catch {
    throw new CloudError(`Couldn't reach ${service}.`, 0);
  }
  if (res.status === 401) throw new CloudAuthError(`${service} needs you to sign in again.`, claimsChallenge(res.headers.get("WWW-Authenticate")));
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: { message?: unknown } } | null;
    const why = typeof body?.error?.message === "string" ? body.error.message : `HTTP ${res.status}`;
    throw new CloudError(`${service}: ${why}`, res.status);
  }
  return res;
}
