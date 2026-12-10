// Which provider the user signs in with (owner, 2026-12-10: the sign-in window offers Google and Microsoft). The
// choice is remembered only after a sign-in with it works, so a cancelled try never switches away from an account
// that is still signed in.
import type { KeyValueStore } from "../kv";
import type { SignInIdentity } from "../license/service";
import type { AuthProvider, ProviderId } from "./provider";

/** storage.local: the provider of the last sign-in that worked. */
export const PROVIDER_CHOICE_KEY = "authProvider";

export interface ProviderChoice {
  /** The providers this build can sign in with, in the order the sign-in window shows them. */
  readonly available: readonly ProviderId[];
  /** The provider of the last sign-in that worked, else the first available one; one that can't sign in when none is. */
  current(): Promise<AuthProvider>;
  /**
   * The provider's account picker (call from a click). When it works, `id` becomes the current provider and the
   * others are signed out. Returns the sign-in token, or null when it didn't finish (closed, refused, offline).
   */
  signIn(id: ProviderId): Promise<string | null>;
  /** For the license service: each call goes to current(). */
  readonly identity: SignInIdentity;
}

export interface ProviderChoiceOptions {
  /** Every provider the app knows; unavailable ones (no client id in this build) are skipped. */
  providers: readonly AuthProvider[];
  area: KeyValueStore;
  /** Apps that already store the choice under another name. */
  key?: string;
}

/** A provider that can't sign in: what current() gives when the build has none. */
export const NO_PROVIDER: AuthProvider = {
  id: "google",
  available: false,
  storageScopes: [],
  signInToken: async () => null,
  chooseAccount: async () => null,
  signOut: async () => {},
  accessToken: async () => null,
  profile: async () => ({ email: null, name: null }),
  needsSignIn: async () => false,
  invalidate: async () => {},
  storage: () => { throw new Error("No sign-in in this build."); },
};

export function providerChoice({ providers, area, key = PROVIDER_CHOICE_KEY }: ProviderChoiceOptions): ProviderChoice {
  const usable = providers.filter((p) => p.available);
  const byId = (id: unknown) => usable.find((p) => p.id === id);

  async function current(): Promise<AuthProvider> {
    return byId((await area.get(key))[key]) ?? usable[0] ?? NO_PROVIDER;
  }

  return {
    available: usable.map((p) => p.id),
    current,
    async signIn(id) {
      const provider = byId(id);
      if (!provider) return null;
      const token = await provider.chooseAccount();
      if (!token) return token;
      await Promise.all(usable.filter((p) => p !== provider).map((p) => p.signOut()));
      await area.set({ [key]: id });
      return token;
    },
    identity: {
      available: usable.length > 0,
      signInToken: async (interactive) => (await current()).signInToken(interactive),
      profile: async (token) => (await current()).profile(token),
      needsSignIn: async () => (await current()).needsSignIn(),
      async signOut() {
        await Promise.all(usable.map((p) => p.signOut()));
        await area.set({ [key]: null });
      },
    },
  };
}
