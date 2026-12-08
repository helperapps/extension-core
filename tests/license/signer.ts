/** Test helpers: a real ES256 key pair and a signer that produces server-shaped tokens. */
const toBase64 = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const toBase64Url = (s: string) => btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const bytesToBase64Url = (bytes: ArrayBuffer) =>
  toBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

export async function makeSigner() {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const publicKey = toBase64(await crypto.subtle.exportKey("spki", pair.publicKey));

  async function sign(claims: Record<string, unknown>, header: Record<string, unknown> = { alg: "ES256", typ: "JWT" }) {
    const body = `${toBase64Url(JSON.stringify(header))}.${toBase64Url(JSON.stringify(claims))}`;
    const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode(body));
    return `${body}.${bytesToBase64Url(sig)}`;
  }

  /** A token like the license server issues: product tippani, valid for `ttlSeconds`. */
  const token = (overrides: Record<string, unknown> = {}, ttlSeconds = 2 * 24 * 3600) =>
    sign({
      product: "tippani",
      aud: "tippani-client",
      userId: "u-1",
      instanceId: "lki_1",
      licenseKey: "KEY-1234-ABCD",
      exp: Math.floor(Date.now() / 1000) + ttlSeconds,
      ...overrides,
    });

  return { publicKey, sign, token };
}
