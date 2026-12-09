import { expect, mock, test } from "bun:test";
import { licenseApi, LicenseApiError } from "../../src/license/api";

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

test("activate posts the key and token, returns the grant", async () => {
  const fetchFn = mock(async (_u: string, _i?: RequestInit) => json(200, { token: "t", licenseKey: "K" }));
  const api = licenseApi("https://ls.dev", fetchFn);
  expect(await api.activate("google-token", "K")).toEqual({ token: "t", licenseKey: "K" });
  const [url, init] = fetchFn.mock.calls[0]!;
  expect(url).toBe("https://ls.dev/license/activate");
  expect(JSON.parse(String(init?.body))).toEqual({ accessToken: "google-token", licenseKey: "K" });
});

test("token: 404 means no license, not an error", async () => {
  const api = licenseApi("https://ls.dev", async () => json(404, { message: "license not found" }));
  expect(await api.token("g")).toBeNull();
});

test("server errors carry the server's message and status", async () => {
  const api = licenseApi("https://ls.dev", async () => json(403, { message: "This license key is for a different product." }));
  const err = (await api.activate("g", "K").catch((e: unknown) => e)) as LicenseApiError;
  expect(err).toBeInstanceOf(LicenseApiError);
  expect([err.status, err.message]).toEqual([403, "This license key is for a different product."]);
});

test("network failure and malformed responses", async () => {
  const offline = licenseApi("https://ls.dev", async () => {
    throw new TypeError("Failed to fetch");
  });
  expect(((await offline.token("g").catch((e: unknown) => e)) as LicenseApiError).status).toBe(0);

  const weird = licenseApi("https://ls.dev", async () => json(200, { token: 1 }));
  await expect(weird.activate("g", "K")).rejects.toThrow("Unexpected response");

  const html = licenseApi("https://ls.dev", async () => new Response("<html>", { status: 502 }));
  await expect(html.activate("g", "K")).rejects.toThrow("License server error (502).");
});

test("checkoutTicket posts the Google token and returns the ticket with the product's own return page", async () => {
  const returnUrl = "https://ls.dev/checkout/done/tippani?ticket=v1.abc.def";
  const fetchFn = mock(async (_u: string, _i?: RequestInit) => json(200, { ticket: "v1.abc.def", returnUrl }));
  const api = licenseApi("https://ls.dev", fetchFn);
  expect(await api.checkoutTicket("google-token")).toEqual({ ticket: "v1.abc.def", returnUrl });
  const [url, init] = fetchFn.mock.calls[0]!;
  expect(url).toBe("https://ls.dev/checkout/ticket");
  expect(JSON.parse(String(init?.body))).toEqual({ accessToken: "google-token" });

  const empty = licenseApi("https://ls.dev", async () => json(200, {}));
  await expect(empty.checkoutTicket("g")).rejects.toThrow("Unexpected response");
});

test("an older server (no returnUrl) or one pointing elsewhere: the shared return page, with the ticket", async () => {
  for (const extra of [{}, { returnUrl: "https://evil.example/checkout/done/tippani" }, { returnUrl: "not a url" }]) {
    const api = licenseApi("https://ls.dev", async () => json(200, { ticket: "v1.a+b/c.d", ...extra }));
    const url = new URL((await api.checkoutTicket("g")).returnUrl);
    expect(url.origin + url.pathname).toBe("https://ls.dev/checkout/done");
    expect(url.searchParams.get("ticket")).toBe("v1.a+b/c.d");
  }
});

test("rate-limited (429) says to wait, whatever the body", async () => {
  const api = licenseApi("https://ls.dev", async () => new Response("Too Many Requests", { status: 429 }));
  const err = (await api.token("g").catch((e: unknown) => e)) as LicenseApiError;
  expect([err.status, err.message]).toEqual([429, "Too many attempts. Wait a minute and try again."]);
});

test("an app's own messages (e.g. translated)", async () => {
  const offline = licenseApi("https://ls.dev", async () => { throw new TypeError("Failed to fetch"); }, { offline: "Hors ligne." });
  await expect(offline.token("g")).rejects.toThrow("Hors ligne.");
  const html = licenseApi("https://ls.dev", async () => new Response("<html>", { status: 502 }), { server: (s) => `Erreur ${s}` });
  await expect(html.activate("g", "K")).rejects.toThrow("Erreur 502");
});
