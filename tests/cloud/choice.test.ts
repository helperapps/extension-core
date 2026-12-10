import { expect, test } from "bun:test";
import type { KeyValueStore } from "../../src/kv";
import { NO_PROVIDER, PROVIDER_CHOICE_KEY, providerChoice } from "../../src/cloud/choice";
import type { AuthProvider, ProviderId } from "../../src/cloud/provider";

function memory(): KeyValueStore & { data: Record<string, unknown> } {
  const data: Record<string, unknown> = {};
  return { data, get: async (k) => ({ [k]: data[k] }), set: async (i) => void Object.assign(data, i) };
}

const signedOut: ProviderId[] = [];

/** A provider whose account picker gives `token` (null: the user closed it). */
const fake = (id: ProviderId, { available = true, token = `${id}-token` as string | null } = {}): AuthProvider => ({
  ...NO_PROVIDER,
  id,
  available,
  signInToken: async () => token,
  chooseAccount: async () => token,
  signOut: async () => void signedOut.push(id),
  profile: async () => ({ email: `${id}@example.com`, name: id }),
  needsSignIn: async () => id === "google",
});

test("lists only providers this build can use, in order", () => {
  const c = providerChoice({ providers: [fake("google"), fake("microsoft", { available: false })], area: memory() });
  expect(c.available).toEqual(["google"]);
  expect(c.identity.available).toBe(true);
});

test("current: the remembered provider, else the first available, else one that can't sign in", async () => {
  const area = memory();
  const c = providerChoice({ providers: [fake("google"), fake("microsoft")], area });
  expect((await c.current()).id).toBe("google");
  area.data[PROVIDER_CHOICE_KEY] = "microsoft";
  expect((await c.current()).id).toBe("microsoft");
  // A remembered provider this build no longer has: the first available one.
  expect((await providerChoice({ providers: [fake("google"), fake("microsoft", { available: false })], area }).current()).id).toBe("google");
  const none = providerChoice({ providers: [], area: memory() });
  expect(await none.current()).toBe(NO_PROVIDER);
  expect(none.identity.available).toBe(false);
});

test("a sign-in that works switches the provider; one that doesn't finish keeps the old one", async () => {
  const area = memory();
  const c = providerChoice({ providers: [fake("google"), fake("microsoft", { token: null })], area });
  expect(await c.signIn("microsoft")).toBeNull();
  expect(area.data[PROVIDER_CHOICE_KEY]).toBeUndefined();
  expect(await c.signIn("google")).toBe("google-token");
  expect(area.data[PROVIDER_CHOICE_KEY]).toBe("google");
});

test("identity sends each call to the current provider", async () => {
  const area = memory();
  const c = providerChoice({ providers: [fake("google"), fake("microsoft")], area });
  expect(await c.identity.needsSignIn()).toBe(true);
  await c.signIn("microsoft");
  expect(await c.identity.needsSignIn()).toBe(false);
  expect(await c.identity.signInToken(false)).toBe("microsoft-token");
  expect((await c.identity.profile("t")).email).toBe("microsoft@example.com");
});

test("an unknown provider id signs in nobody", async () => {
  const c = providerChoice({ providers: [fake("google")], area: memory() });
  expect(await c.signIn("microsoft")).toBeNull();
});

test("signing in with one provider signs the other out; identity.signOut signs out of all and forgets the choice", async () => {
  signedOut.length = 0;
  const area = memory();
  const c = providerChoice({ providers: [fake("google"), fake("microsoft")], area });
  await c.signIn("microsoft");
  expect(signedOut).toEqual(["google"]);
  await c.identity.signOut();
  expect(signedOut).toEqual(["google", "google", "microsoft"]);
  expect(area.data[PROVIDER_CHOICE_KEY]).toBeNull();
});
