/** The claims an extension relies on in a license token (signed by the license server). */
export interface LicenseClaims {
  product: string;
  userId: string;
  licenseKey: string;
  /** Seconds since the epoch. */
  exp: number;
}

export type TokenCheck =
  | { valid: true; claims: LicenseClaims }
  /** Expired: correctly signed, so its claims can still be trusted for who it was issued to. */
  | { valid: false; reason: "expired"; claims: LicenseClaims }
  | { valid: false; reason: "malformed" | "bad-signature" | "wrong-product" };

function fromBase64(b64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function fromBase64Url(part: string): Uint8Array<ArrayBuffer> {
  const b64 = part.replace(/-/g, "+").replace(/_/g, "/");
  return fromBase64(b64 + "=".repeat((4 - (b64.length % 4)) % 4));
}

const keyCache = new Map<string, Promise<CryptoKey>>();
function importPublicKey(spkiBase64: string): Promise<CryptoKey> {
  let key = keyCache.get(spkiBase64);
  if (!key) {
    key = crypto.subtle.importKey("spki", fromBase64(spkiBase64), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    keyCache.set(spkiBase64, key);
  }
  return key;
}

function isClaims(v: unknown): v is LicenseClaims {
  const c = v as Partial<LicenseClaims> | null;
  return (
    !!c &&
    typeof c.product === "string" &&
    typeof c.userId === "string" &&
    typeof c.licenseKey === "string" &&
    typeof c.exp === "number"
  );
}

/**
 * Check an ES256 license token against the public key built into this extension:
 * signature, expiry and product. Never trust a key that came with the token.
 */
export async function checkLicenseToken(
  token: string,
  opts: { publicKey: string; product: string; nowSeconds?: number },
): Promise<TokenCheck> {
  const parts = token.split(".");
  if (parts.length !== 3) return { valid: false, reason: "malformed" };
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];

  let header: { alg?: unknown };
  let claims: unknown;
  let signature: Uint8Array<ArrayBuffer>;
  try {
    header = JSON.parse(new TextDecoder().decode(fromBase64Url(headerPart)));
    claims = JSON.parse(new TextDecoder().decode(fromBase64Url(payloadPart)));
    signature = fromBase64Url(signaturePart);
  } catch {
    return { valid: false, reason: "malformed" };
  }
  // Pin the algorithm: never let the token choose how it's verified.
  if (header.alg !== "ES256" || !isClaims(claims)) return { valid: false, reason: "malformed" };

  const ok = await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    await importPublicKey(opts.publicKey),
    signature,
    new TextEncoder().encode(`${headerPart}.${payloadPart}`),
  );
  if (!ok) return { valid: false, reason: "bad-signature" };

  const now = opts.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (claims.exp <= now) return { valid: false, reason: "expired", claims };
  if (claims.product !== opts.product) return { valid: false, reason: "wrong-product" };
  return { valid: true, claims };
}
