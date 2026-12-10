import { describe, expect, test } from "bun:test";
import { checkLicenseToken } from "../../src/license/token";
import { makeSigner } from "./signer";

const signer = await makeSigner();
const opts = { publicKey: signer.publicKey, product: "tippani" };

describe("checkLicenseToken", () => {
  test("accepts a valid token and returns its claims", async () => {
    const res = await checkLicenseToken(await signer.token(), opts);
    expect(res).toMatchObject({ valid: true, claims: { product: "tippani", licenseKey: "KEY-1234-ABCD" } });
  });

  test("rejects tokens signed by another key (e.g. a self-made key pair)", async () => {
    const other = await makeSigner();
    expect(await checkLicenseToken(await other.token(), opts)).toEqual({ valid: false, reason: "bad-signature" });
  });

  test("rejects a tampered payload", async () => {
    const [h, , s] = (await signer.token()).split(".");
    const forged = btoa(JSON.stringify({ product: "tippani", userId: "x", licenseKey: "k", exp: 9999999999 }))
      .replace(/=+$/, "")
      .replace(/\+/g, "-")
      .replace(/\//g, "_");
    expect(await checkLicenseToken(`${h}.${forged}.${s}`, opts)).toEqual({ valid: false, reason: "bad-signature" });
  });

  test("rejects expired tokens, using seconds", async () => {
    expect(await checkLicenseToken(await signer.token({}, -1), opts)).toMatchObject({ valid: false, reason: "expired", claims: { userId: "u-1" } }); // still says whose
    const t = await signer.token({ exp: 1_000 });
    expect((await checkLicenseToken(t, { ...opts, nowSeconds: 999 })).valid).toBe(true);
    expect((await checkLicenseToken(t, { ...opts, nowSeconds: 1_000 })).valid).toBe(false);
  });

  test("rejects another product's token", async () => {
    expect(await checkLicenseToken(await signer.token({ product: "ukit" }), opts)).toEqual({
      valid: false,
      reason: "wrong-product",
    });
  });

  test("rejects other algorithms and malformed input", async () => {
    const none = await signer.sign({ product: "tippani", userId: "u", licenseKey: "k", exp: 9999999999 }, { alg: "none" });
    expect(await checkLicenseToken(none, opts)).toEqual({ valid: false, reason: "malformed" });
    expect(await checkLicenseToken("a.b", opts)).toEqual({ valid: false, reason: "malformed" });
    expect(await checkLicenseToken("!!.@@.##", opts)).toEqual({ valid: false, reason: "malformed" });
    const noClaims = await signer.sign({ exp: 9999999999 });
    expect(await checkLicenseToken(noClaims, opts)).toEqual({ valid: false, reason: "malformed" });
  });
});
