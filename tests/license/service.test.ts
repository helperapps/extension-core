import { beforeEach, describe, expect, mock, test } from "bun:test";
import { type LicenseApi, LicenseApiError } from "../../src/license/api";
import { ACCOUNT_PROFILE_KEY, createLicenseService, LICENSE_ENDED_KEY, LICENSE_STORAGE_KEY, LicenseActionError } from "../../src/license/service";
import { makeSigner } from "./signer";

const signer = await makeSigner();

/** An in-memory KeyValueStore, like browser.storage.local. */
class MemoryArea { data: Record<string, unknown> = {}; async get(k: string) { return { [k]: this.data[k] }; } async set(items: Record<string, unknown>) { Object.assign(this.data, items); } }
let area: MemoryArea;
let api: {
  activate: ReturnType<typeof mock>;
  token: ReturnType<typeof mock>;
  checkoutTicket: ReturnType<typeof mock>;
};
/** A fake AuthProvider; for Google the sign-in token is an access token, so both come from one mock. */
let identity: { id: "google"; available: boolean; storageScopes: string[]; accessToken: ReturnType<typeof mock>; signInToken: ReturnType<typeof mock>; profile: ReturnType<typeof mock>; needsSignIn: ReturnType<typeof mock>; invalidate: ReturnType<typeof mock>; chooseAccount: ReturnType<typeof mock>; signOut: ReturnType<typeof mock>; storage: () => never };

function service(extra: Partial<Parameters<typeof createLicenseService>[0]> = {}) {
  return createLicenseService({
    area,
    api: api as unknown as LicenseApi,
    identity,
    publicKey: signer.publicKey,
    product: "tippani",
    ...extra,
  });
}

const actionError = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e as LicenseActionError);

beforeEach(async () => {
  area = new MemoryArea();
  api = {
    activate: mock(async () => ({ token: await signer.token(), licenseKey: "KEY-1234-ABCD" })),
    token: mock(async () => ({ token: await signer.token(), licenseKey: "KEY-1234-ABCD" })),
    checkoutTicket: mock(async () => ({ ticket: "TICKET-1", returnUrl: "https://ls.dev/checkout/done/tippani?ticket=TICKET-1" })),
  };
  const token = mock(async () => "google-token");
  identity = { id: "google", available: true, storageScopes: [], storage: () => { throw new Error("no storage"); }, accessToken: token, signInToken: token, profile: mock(async () => ({ email: "me@example.com", name: "Asha Rao" })), needsSignIn: mock(async () => false), invalidate: mock(async () => {}), chooseAccount: token, signOut: mock(async () => {}) };
});

describe("status", () => {
  test("free without a cached license", async () => {
    expect(await service().status()).toEqual({ plan: "free" });
  });

  test("pro with a valid cached token; free once it expires or if forged", async () => {
    await area.set({ [LICENSE_STORAGE_KEY]: { token: await signer.token(), licenseKey: "KEY-1234-ABCD" } });
    expect(await service().status()).toMatchObject({ plan: "pro", licenseKey: "KEY-1234-ABCD" });

    await area.set({ [LICENSE_STORAGE_KEY]: { token: await signer.token({}, -10), licenseKey: "K" } });
    expect((await service().status()).plan).toBe("free");

    const forger = await makeSigner();
    await area.set({ [LICENSE_STORAGE_KEY]: { token: await forger.token(), licenseKey: "K" } });
    expect((await service().status()).plan).toBe("free");
  });
});

describe("activate", () => {
  test("signs in interactively, activates, caches, returns Pro", async () => {
    const s = await service().activate("  KEY-1234-ABCD ");
    expect(s.plan).toBe("pro");
    expect(identity.accessToken).toHaveBeenCalledWith(true);
    expect(api.activate).toHaveBeenCalledWith("google-token", "KEY-1234-ABCD");
    expect((await service().status()).plan).toBe("pro");
  });

  test("not signed in: the default message, or the app's own", async () => {
    identity.accessToken.mockResolvedValueOnce(null);
    const err = await actionError(service().activate("K"));
    expect(err?.code).toBe("sign-in");
    expect(err?.message).toBe("Sign in to use Pro. Free keeps working either way.");
    identity.accessToken.mockResolvedValueOnce(null);
    const own = await actionError(service({ messages: { signIn: "Melde dich an." } }).activate("K"));
    expect(own?.message).toBe("Melde dich an.");
  });

  test("an app's own storage keys (existing installs keep their license)", async () => {
    const keys = { license: "hoplink.license", ended: "hoplink.licenseEnded", profile: "hoplink.accountProfile" };
    api.activate.mockResolvedValueOnce({ token: await signer.token(), licenseKey: "KEY-1" });
    await service({ keys }).activate("KEY-1");
    const raw = await area.get("hoplink.license");
    expect(raw["hoplink.license"]).toMatchObject({ licenseKey: "KEY-1" });
    expect((await area.get("license")).license).toBeUndefined();
    expect((await service({ keys }).status()).plan).toBe("pro");
    expect((await service().status()).plan).toBe("free");
  });

  test("build without an OAuth client", async () => {
    identity.available = false;
    expect((await actionError(service().activate("K")))?.code).toBe("unavailable");
  });

  test("empty key", async () => {
    expect((await actionError(service().activate("  ")))?.code).toBe("invalid");
    expect(api.activate).not.toHaveBeenCalled();
  });

  test("server refusals come through with their message", async () => {
    api.activate.mockRejectedValueOnce(new LicenseApiError("This license key is for a different product.", 403));
    const err = await actionError(service().activate("UKIT-KEY"));
    expect([err?.code, err?.message]).toEqual(["server", "This license key is for a different product."]);
  });

  test("a token this build can't verify is not stored", async () => {
    const forger = await makeSigner();
    api.activate.mockResolvedValueOnce({ token: await forger.token(), licenseKey: "K" });
    expect((await actionError(service().activate("K")))?.code).toBe("server");
    expect((await service().status()).plan).toBe("free");
  });
});

describe("restore", () => {
  test("finds the account's license", async () => {
    expect((await service().restore()).plan).toBe("pro");
  });

  test("no license for this account", async () => {
    api.token.mockResolvedValueOnce(null);
    expect((await actionError(service().restore()))?.code).toBe("not-found");
  });
});

describe("account and sign-in", () => {
  test("account: no prompt; null when the silent check fails, which keeps the saved profile", async () => {
    expect(await service().account()).toEqual({ email: "me@example.com", name: "Asha Rao" });
    expect(identity.accessToken).toHaveBeenLastCalledWith(false);
    expect(area.data[ACCOUNT_PROFILE_KEY]).toEqual({ email: "me@example.com", name: "Asha Rao" }); // kept for the author line
    identity.profile.mockResolvedValueOnce({ email: null, name: null }); // offline lookup: the last name stays
    await service().account();
    expect(area.data[ACCOUNT_PROFILE_KEY]).toEqual({ email: "me@example.com", name: "Asha Rao" });
    identity.accessToken.mockResolvedValueOnce(null);
    expect(await service().account()).toBeNull();
    expect(area.data[ACCOUNT_PROFILE_KEY]).toEqual({ email: "me@example.com", name: "Asha Rao" }); // offline or signed out: the name stays
  });

  test("signIn: Chrome's prompt, then the account; declined is a sign-in error", async () => {
    expect(await service().signIn()).toEqual({ email: "me@example.com", name: "Asha Rao" });
    expect(identity.accessToken).toHaveBeenLastCalledWith(true);
    identity.accessToken.mockResolvedValueOnce(null);
    expect((await actionError(service().signIn()))?.code).toBe("sign-in");
  });

  test("a build without an OAuth client can't sign in", async () => {
    identity = { ...identity, available: false };
    expect(service().signInAvailable).toBe(false);
    expect(await service().account()).toBeNull();
    expect((await actionError(service().signIn()))?.code).toBe("unavailable");
  });
});

describe("refreshIfDue", () => {
  test("does nothing without a license, or with plenty of time left", async () => {
    await service().refreshIfDue();
    await area.set({ [LICENSE_STORAGE_KEY]: { token: await signer.token({}, 40 * 3600), licenseKey: "K" } });
    await service().refreshIfDue();
    expect(api.token).not.toHaveBeenCalled();
  });

  test("refreshes silently when under a day is left", async () => {
    await area.set({ [LICENSE_STORAGE_KEY]: { token: await signer.token({}, 3600), licenseKey: "K" } });
    await service().refreshIfDue();
    expect(identity.accessToken).toHaveBeenCalledWith(false);
    expect((await service().status()).expiresAt).toBeGreaterThan(Math.floor(Date.now() / 1000) + 40 * 3600);
  });

  test("revoked (401) or removed (404) drops to Free, and records when", async () => {
    await area.set({ [LICENSE_STORAGE_KEY]: { token: await signer.token({}, 3600), licenseKey: "K" } });
    api.token.mockRejectedValueOnce(new LicenseApiError("License Validation Failed", 401));
    await service().refreshIfDue();
    expect((await service().status()).plan).toBe("free");
    expect(typeof (await area.get(LICENSE_ENDED_KEY))[LICENSE_ENDED_KEY]).toBe("number");

    await area.set({ [LICENSE_STORAGE_KEY]: { token: await signer.token({}, 3600), licenseKey: "K" } });
    api.token.mockResolvedValueOnce(null);
    await service().refreshIfDue();
    expect((await service().status()).plan).toBe("free");
  });

  test("offline or signed out of Chrome: keeps the cached license", async () => {
    await area.set({ [LICENSE_STORAGE_KEY]: { token: await signer.token({}, 3600), licenseKey: "K" } });
    api.token.mockRejectedValueOnce(new LicenseApiError("Couldn't reach the license server.", 0));
    await service().refreshIfDue();
    identity.accessToken.mockResolvedValueOnce(null);
    await service().refreshIfDue();
    expect((await service().status()).plan).toBe("pro");
  });
});

describe("buying without a key", () => {
  test("prepareCheckout: a ticket for the signed-in account and where checkout returns", async () => {
    expect(await service().prepareCheckout()).toEqual({ ticket: "TICKET-1", returnUrl: "https://ls.dev/checkout/done/tippani?ticket=TICKET-1" });
    expect(identity.accessToken).toHaveBeenCalledWith(false); // never a prompt
    expect(api.checkoutTicket).toHaveBeenCalledWith("google-token");
  });

  test("prepareCheckout: null when signed out, server unreachable, or no sign-in in this build", async () => {
    identity.accessToken.mockResolvedValueOnce(null);
    expect(await service().prepareCheckout()).toBeNull();
    api.checkoutTicket.mockRejectedValueOnce(new LicenseApiError("Couldn't reach the license server.", 0));
    expect(await service().prepareCheckout()).toBeNull();
    identity.available = false;
    expect(await service().prepareCheckout()).toBeNull();
  });

  test("checkForPurchase: null until the server has a license, then Pro (cached)", async () => {
    api.token.mockResolvedValueOnce(null);
    expect(await service().checkForPurchase()).toBeNull();
    expect((await service().status()).plan).toBe("free");
    expect(await service().checkForPurchase()).toMatchObject({ plan: "pro", licenseKey: "KEY-1234-ABCD" });
    expect((await service().status()).plan).toBe("pro");
    expect(identity.accessToken).toHaveBeenCalledWith(false);
  });

  test("checkForPurchase never throws (it's polled): offline, signed out, unverifiable token", async () => {
    api.token.mockRejectedValueOnce(new LicenseApiError("Couldn't reach the license server.", 0));
    expect(await service().checkForPurchase()).toBeNull();
    identity.accessToken.mockResolvedValueOnce(null);
    expect(await service().checkForPurchase()).toBeNull();
    api.token.mockResolvedValueOnce({ token: "forged.token.here", licenseKey: "K" });
    expect(await service().checkForPurchase()).toBeNull();
    expect((await service().status()).plan).toBe("free");
  });
});

describe("signed out and account switches", () => {
  test("status says when the provider wants a new sign-in, on Free and on Pro", async () => {
    identity.needsSignIn.mockResolvedValue(true);
    expect(await service().status()).toEqual({ plan: "free", signInNeeded: true });
    await area.set({ [LICENSE_STORAGE_KEY]: { token: await signer.token(), licenseKey: "KEY-1234-ABCD" } });
    expect(await service().status()).toMatchObject({ plan: "pro", signInNeeded: true });
    await area.set({ [LICENSE_STORAGE_KEY]: { token: await signer.token({}, -10), licenseKey: "K" } });
    expect(await service().status()).toEqual({ plan: "free", signInNeeded: true }); // expired while signed out: "Sign in to keep Pro"
  });

  test("signOut: the provider's tokens, the saved account and the license go; Free until the account is back", async () => {
    await area.set({ [LICENSE_STORAGE_KEY]: { token: await signer.token(), licenseKey: "KEY-1234-ABCD" }, [ACCOUNT_PROFILE_KEY]: { email: "me@example.com", name: "Asha Rao" } });
    await service().signOut();
    expect(identity.signOut).toHaveBeenCalledTimes(1);
    expect(area.data[ACCOUNT_PROFILE_KEY]).toBeNull();
    expect(await service().status()).toEqual({ plan: "free" });
    expect(await service().checkForPurchase()).toMatchObject({ plan: "pro" }); // signed in again: the license comes back
  });

  test("Pro of another account than the signed-in one: Free for this account, and renewal leaves the license alone", async () => {
    await area.set({ [LICENSE_STORAGE_KEY]: { token: await signer.token({ userId: "u-1" }, 3600), licenseKey: "KEY-1234-ABCD" } });
    identity.profile.mockResolvedValue({ email: "b@example.com", name: "B", userId: "u-2" });
    await service().refreshIfDue();
    expect(api.token).not.toHaveBeenCalled(); // would find no license for u-2 and end Pro
    expect(area.data[ACCOUNT_PROFILE_KEY]).toMatchObject({ userId: "u-2" });
    expect(await service().status()).toEqual({ plan: "free" });
    // Signing in with the license's account again: Pro again.
    identity.profile.mockResolvedValue({ email: "a@example.com", name: "A", userId: "u-1" });
    await service().signIn();
    expect(await service().status()).toMatchObject({ plan: "pro", licenseKey: "KEY-1234-ABCD" });
  });

  test("an expired license of another account isn't renewed for this one either", async () => {
    await area.set({ [LICENSE_STORAGE_KEY]: { token: await signer.token({ userId: "u-1" }, -10), licenseKey: "K" } });
    identity.profile.mockResolvedValue({ email: "b@example.com", name: "B", userId: "u-2" });
    await service().refreshIfDue();
    expect(api.token).not.toHaveBeenCalled();
    expect(area.data[LICENSE_ENDED_KEY]).toBeUndefined(); // no false "Pro ended"
  });

  test("the same account (or an unknown id) renews as before", async () => {
    await area.set({ [LICENSE_STORAGE_KEY]: { token: await signer.token({ userId: "u-1" }, 3600), licenseKey: "KEY-1234-ABCD" } });
    identity.profile.mockResolvedValue({ email: "a@example.com", name: "A", userId: "u-1" });
    await service().refreshIfDue();
    expect(api.token).toHaveBeenCalledTimes(1);
    identity.profile.mockResolvedValue({ email: null, name: null }); // userinfo offline: no id to compare
    await area.set({ [LICENSE_STORAGE_KEY]: { token: await signer.token({ userId: "u-1" }, 3600), licenseKey: "KEY-1234-ABCD" } });
    await service().refreshIfDue();
    expect(api.token).toHaveBeenCalledTimes(2);
  });
});
