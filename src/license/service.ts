import type { KeyValueStore } from "../kv";
import type { AuthProvider } from "../cloud/provider";
import { type LicenseApi, LicenseApiError, type LicenseGrant } from "./api";
import { DEFAULT_LICENSE_MESSAGES, type LicenseMessages } from "./messages";
import { checkLicenseToken, type TokenCheck } from "./token";

export type Plan = "free" | "pro";

/**
 * storage.local: the signed-in account's { email, name, id, userId }, for the author line. Kept when a silent check
 * fails (offline, or signed out: needsSignIn says so); replaced by the next sign-in.
 */
export const ACCOUNT_PROFILE_KEY = "accountProfile";

export const LICENSE_STORAGE_KEY = "license";
/** When the license server last took Pro away (refund, cancelled subscription): the dashboard says so once. */
export const LICENSE_ENDED_KEY = "licenseEnded";

/** Refresh when the cached token has less than this left (tokens last 2 days). */
export const REFRESH_WITHIN_SECONDS = 24 * 60 * 60;

export interface LicenseStatus {
  plan: Plan;
  /** Present on Pro: the activated key (for display, masked). */
  licenseKey?: string;
  /** Present on Pro: when the cached token stops proving Pro, in seconds. */
  expiresAt?: number;
  /**
   * The user had signed in and the provider now says they're signed out: tell them, so Pro (renewed every 2 days)
   * and sync don't stop unexplained. Signing in again (a click) clears it.
   */
  signInNeeded?: true;
}

/** Problems the user can act on; the UI shows the message. */
export class LicenseActionError extends Error {
  override name = "LicenseActionError";
  constructor(
    message: string,
    readonly code: "unavailable" | "sign-in" | "invalid" | "not-found" | "server",
  ) {
    super(message);
  }
}

/** The signed-in account, as far as the extension is allowed to see it. */
export interface Account {
  email: string | null;
  name: string | null;
  /** Pseudonymous author id (cloud/provider.ts authorId), when the provider gave the account's id. */
  id?: string | null;
  /** The provider's account id as the license token's `userId` (Profile.userId). */
  userId?: string | null;
}

export interface LicenseService {
  /** Plan from the cached token (verified locally, works offline). */
  status(): Promise<LicenseStatus>;
  /** False when this build can't sign in (no OAuth client): Pro isn't offered. */
  readonly signInAvailable: boolean;
  /**
   * The signed-in account, without any prompt; null when not signed in or the extension
   * hasn't been allowed to use the account yet.
   */
  account(): Promise<Account | null>;
  /** Chrome's sign-in / consent, then the account. Call from a click. */
  signIn(): Promise<Account>;
  /**
   * Sign out on this device: the provider's tokens, the saved account and the cached license go (Pro is the
   * account's: checkForPurchase brings it back after the next sign-in). Data on the device stays.
   */
  signOut(): Promise<void>;
  /** Activate a purchased key. Call from a click: it may show Chrome's sign-in. */
  activate(licenseKey: string): Promise<LicenseStatus>;
  /** Find an existing purchase for this Chrome account. Call from a click. */
  restore(): Promise<LicenseStatus>;
  /**
   * Prepare a checkout for the signed-in account: a ticket naming it (sent as checkout
   * metadata) and where checkout returns the buyer. With these the server activates the
   * purchase by itself. Null when that isn't possible (not signed in, server unreachable):
   * checkout still works and the key arrives by email.
   */
  prepareCheckout(): Promise<CheckoutLink | null>;
  /**
   * After checkout: is there a license for this account now? Pro if so, else null. No
   * prompt, never throws (it's polled).
   */
  checkForPurchase(): Promise<LicenseStatus | null>;
  /** Best-effort background refresh when the cached token is close to expiring. */
  refreshIfDue(): Promise<void>;
}

export interface CheckoutLink {
  ticket: string;
  returnUrl: string;
}

interface Cached {
  token: string;
  licenseKey: string;
}

/** What the license service needs of a provider: sign-in only (a ProviderChoice's `identity` is one). */
export type SignInIdentity = Pick<AuthProvider, "available" | "signInToken" | "profile" | "needsSignIn" | "signOut">;

export interface LicenseServiceDeps {
  area: KeyValueStore;
  api: LicenseApi;
  identity: SignInIdentity;
  publicKey: string;
  product: string;
  nowSeconds?: () => number;
  /** What users see; English by default. */
  messages?: Partial<LicenseMessages>;
  /** storage.local keys, for apps that already store these under other names. */
  keys?: Partial<StorageKeys>;
}

export interface StorageKeys {
  license: string;
  ended: string;
  profile: string;
}

export const DEFAULT_STORAGE_KEYS: StorageKeys = { license: LICENSE_STORAGE_KEY, ended: LICENSE_ENDED_KEY, profile: ACCOUNT_PROFILE_KEY };

export function createLicenseService({
  area,
  api,
  identity,
  publicKey,
  product,
  nowSeconds = () => Math.floor(Date.now() / 1000),
  messages: customMessages,
  keys: customKeys,
}: LicenseServiceDeps): LicenseService {
  const m = { ...DEFAULT_LICENSE_MESSAGES, ...customMessages };
  const { license: LICENSE_STORAGE_KEY, ended: LICENSE_ENDED_KEY, profile: ACCOUNT_PROFILE_KEY } = { ...DEFAULT_STORAGE_KEYS, ...customKeys };
  async function readCached(): Promise<Cached | null> {
    const raw = (await area.get(LICENSE_STORAGE_KEY))[LICENSE_STORAGE_KEY] as Partial<Cached> | undefined;
    return typeof raw?.token === "string" && typeof raw.licenseKey === "string" ? { token: raw.token, licenseKey: raw.licenseKey } : null;
  }

  /** Keep the account's name for the author line ("You" → the name) on every surface; an offline lookup keeps the last one. */
  async function remember(profile: Account): Promise<Account> {
    if (profile.email || profile.name) await area.set({ [ACCOUNT_PROFILE_KEY]: profile });
    return profile;
  }

  async function check(token: string) {
    return checkLicenseToken(token, { publicKey, product, nowSeconds: nowSeconds() });
  }

  async function savedProfile(): Promise<Account | null> {
    return ((await area.get(ACCOUNT_PROFILE_KEY))[ACCOUNT_PROFILE_KEY] as Account | null | undefined) ?? null;
  }

  /** Who a correctly signed license token (valid or expired) was issued to. */
  const licenseUserId = (r: TokenCheck) => ("claims" in r ? r.claims.userId : "");

  /** The license is another account's than `profile` (both ids known and different). */
  const isOther = (profile: Account | null, licenseUserId: string) => Boolean(profile?.userId && profile.userId !== licenseUserId);

  async function status(): Promise<LicenseStatus> {
    const flags: Pick<LicenseStatus, "signInNeeded"> = identity.available && (await identity.needsSignIn()) ? { signInNeeded: true } : {};
    const cached = await readCached();
    if (!cached) return { plan: "free", ...flags };
    const result = await check(cached.token);
    if (!result.valid) return { plan: "free", ...flags };
    // Pro is another account's than the signed-in one: this account is Free (owner, 2026-12-10: no reminder).
    if (isOther(await savedProfile(), result.claims.userId)) return { plan: "free", ...flags };
    return { plan: "pro", licenseKey: result.claims.licenseKey, expiresAt: result.claims.exp, ...flags };
  }

  /** Store a grant only if it verifies: a server bug or a spoofed response can't grant Pro. */
  async function store(grant: LicenseGrant): Promise<LicenseStatus> {
    const result = await check(grant.token);
    if (!result.valid) {
      throw new LicenseActionError(m.unverifiable, "server");
    }
    await area.set({ [LICENSE_STORAGE_KEY]: { token: grant.token, licenseKey: grant.licenseKey } satisfies Cached });
    return status();
  }

  async function signedInToken(interactive: boolean): Promise<string> {
    if (!identity.available) throw new LicenseActionError(m.unavailable, "unavailable");
    const token = await identity.signInToken(interactive);
    if (!token) throw new LicenseActionError(m.signIn, "sign-in");
    return token;
  }

  function serverError(err: unknown): never {
    if (err instanceof LicenseActionError) throw err;
    if (err instanceof LicenseApiError) throw new LicenseActionError(err.message, "server");
    throw err;
  }

  return {
    status,

    signInAvailable: identity.available,

    async account() {
      if (!identity.available) return null;
      const token = await identity.signInToken(false);
      if (!token) return null; // offline or signed out: keep the saved profile (status says if sign-in is needed)
      return remember(await identity.profile(token));
    },

    async signIn() {
      return remember(await identity.profile(await signedInToken(true)));
    },

    async signOut() {
      await identity.signOut();
      await area.set({ [ACCOUNT_PROFILE_KEY]: null, [LICENSE_STORAGE_KEY]: null });
    },

    async activate(licenseKey) {
      const key = licenseKey.trim();
      if (!key) throw new LicenseActionError(m.noKey, "invalid");
      const accessToken = await signedInToken(true);
      return api.activate(accessToken, key).then(store, serverError);
    },

    async restore() {
      const accessToken = await signedInToken(true);
      const grant = await api.token(accessToken).catch(serverError);
      if (!grant) {
        throw new LicenseActionError(m.notFound, "not-found");
      }
      return store(grant);
    },

    async prepareCheckout() {
      if (!identity.available) return null;
      try {
        const accessToken = await identity.signInToken(false);
        if (!accessToken) return null;
        return await api.checkoutTicket(accessToken);
      } catch {
        return null;
      }
    },

    async checkForPurchase() {
      if (!identity.available) return null;
      try {
        const accessToken = await identity.signInToken(false);
        if (!accessToken) return null;
        const grant = await api.token(accessToken);
        return grant ? await store(grant) : null;
      } catch {
        return null;
      }
    },

    async refreshIfDue() {
      const cached = await readCached();
      if (!cached || !identity.available) return;
      const result = await check(cached.token);
      const due = !result.valid || result.claims.exp - nowSeconds() < REFRESH_WITHIN_SECONDS;
      if (!due) return;
      const accessToken = await identity.signInToken(false);
      if (!accessToken) return; // offline or signed out: keep what we have until it expires (status says which)
      // Signed in with another account than the license's: renewing would find no license and say "Pro ended".
      // Keep the license for when its account signs in again; status() says Free meanwhile.
      if (isOther(await remember(await identity.profile(accessToken)), licenseUserId(result))) return;
      try {
        const grant = await api.token(accessToken);
        if (grant) await store(grant);
        else await area.set({ [LICENSE_STORAGE_KEY]: null, [LICENSE_ENDED_KEY]: nowSeconds() }); // license removed on the server
      } catch (err) {
        // Revoked (refund, cancelled subscription): drop it. Offline / server down: keep it.
        if (err instanceof LicenseApiError && err.status === 401) await area.set({ [LICENSE_STORAGE_KEY]: null, [LICENSE_ENDED_KEY]: nowSeconds() });
      }
    },


  };
}
