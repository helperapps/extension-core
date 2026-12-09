import type { FetchFn } from "../cloud/provider";
import { DEFAULT_LICENSE_MESSAGES, type LicenseMessages } from "./messages";
/** The license server's response for activate / token. */
export interface LicenseGrant {
  token: string;
  licenseKey: string;
}

export class LicenseApiError extends Error {
  override name = "LicenseApiError";
  constructor(
    message: string,
    /** HTTP status; 0 when the server couldn't be reached. */
    readonly status: number,
  ) {
    super(message);
  }
}


/** Calls fetch unbound: storing `fetch` and calling it as a method throws in some runtimes. */
const globalFetch: FetchFn = (input, init) => fetch(input, init);

export interface LicenseApi {
  /** Activate a license key for the signed-in Google account. */
  activate(accessToken: string, licenseKey: string): Promise<LicenseGrant>;
  /** A fresh token for the account's existing license, or null when it has none. */
  token(accessToken: string): Promise<LicenseGrant | null>;
  /**
   * A checkout ticket naming the signed-in account, sent through checkout so the server activates the purchase for
   * this account by itself (no key to paste), and `returnUrl`: where checkout sends the buyer back (the product's own
   * page, decided by the server; the server activates the key there too).
   */
  checkoutTicket(accessToken: string): Promise<{ ticket: string; returnUrl: string }>;
}

/**
 * The server's return page for this product, when it gave one on its own address; otherwise the shared page that
 * servers from before per-product pages have.
 */
function returnUrlOf(serverUrl: string, given: unknown, ticket: string): string {
  if (typeof given === "string" && URL.canParse(given) && new URL(given).origin === new URL(serverUrl).origin) return given;
  return `${serverUrl}/checkout/done?${new URLSearchParams({ ticket })}`;
}

export function licenseApi(serverUrl: string, fetchFn: FetchFn = globalFetch, messages: Partial<LicenseMessages> = {}): LicenseApi {
  const m = { ...DEFAULT_LICENSE_MESSAGES, ...messages };
  async function post(path: string, body: unknown): Promise<Record<string, unknown>> {
    let res: Response;
    try {
      res = await fetchFn(`${serverUrl}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    } catch {
      throw new LicenseApiError(m.offline, 0);
    }
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    if (res.status === 429) {
      throw new LicenseApiError(m.tooMany, 429);
    }
    if (!res.ok) {
      throw new LicenseApiError(typeof data?.message === "string" ? data.message : m.server(res.status), res.status);
    }
    return data ?? {};
  }

  const unexpected = (status: number) =>
    new LicenseApiError(m.unexpected, status);

  async function grant(path: string, body: unknown): Promise<LicenseGrant> {
    const data = await post(path, body);
    if (typeof data.token !== "string" || typeof data.licenseKey !== "string") throw unexpected(200);
    return { token: data.token, licenseKey: data.licenseKey };
  }

  return {
    activate: (accessToken, licenseKey) => grant("/license/activate", { accessToken, licenseKey }),
    async checkoutTicket(accessToken) {
      const data = await post("/checkout/ticket", { accessToken });
      if (typeof data.ticket !== "string" || !data.ticket) throw unexpected(200);
      return { ticket: data.ticket, returnUrl: returnUrlOf(serverUrl, data.returnUrl, data.ticket) };
    },
    async token(accessToken) {
      try {
        return await grant("/license/token", { accessToken });
      } catch (err) {
        if (err instanceof LicenseApiError && err.status === 404) return null;
        throw err;
      }
    },
  };
}
