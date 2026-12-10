import { describe, expect, test } from "bun:test";
import catalogs from "../../src/i18n/catalogs.json";
import { DEFAULT_LICENSE_MESSAGES, DEFAULT_SIGN_IN_MESSAGES, licenseMessagesFor, pickLocale, SHARED_LOCALES, signInMessagesFor } from "../../src";

describe("shared translations", () => {
  test("every locale has every string, with its placeholders", () => {
    const keys = Object.keys(catalogs.de).sort();
    expect(keys).toHaveLength(21);
    for (const [locale, c] of Object.entries(catalogs) as [string, Record<string, string>][]) {
      expect(Object.keys(c).sort()).toEqual(keys);
      for (const [key, ph] of [["title", "{app}"], ["privacy", "{app}"], ["waitingTitle", "{provider}"], ["failed", "{provider}"], ["license.server", "{status}"]] as const)
        expect(c[key], `${locale} ${key}`).toContain(ph);
      for (const text of Object.values(c)) expect(text.trim()).not.toBe("");
    }
  });

  test("browser tags map to a supported locale, else English", () => {
    expect(pickLocale("de-AT")).toBe("de");
    expect(pickLocale("pt_PT")).toBe("pt-BR");
    expect(pickLocale("zh-TW")).toBe("en-US");
    expect(pickLocale("zh-Hans-CN")).toBe("zh-CN");
    expect(pickLocale("in")).toBe("id");
    expect(pickLocale("nl")).toBe("en-US");
    expect(pickLocale(undefined)).toBe("en-US");
    expect(SHARED_LOCALES).toContain("ja");
  });

  test("sign-in text fills in the app and provider", () => {
    const de = signInMessagesFor("de-DE");
    expect(de.title("Hoplink")).toContain("Hoplink");
    expect(de.title("Hoplink")).not.toContain("{app}");
    expect(de.failed("Google")).toContain("Google");
    expect(de.cancel).not.toBe(DEFAULT_SIGN_IN_MESSAGES.cancel);
    expect(signInMessagesFor("nl")).toBe(DEFAULT_SIGN_IN_MESSAGES);
  });

  test("license errors fill in the status", () => {
    const ja = licenseMessagesFor("ja");
    expect(ja.server(503)).toContain("503");
    expect(ja.offline).not.toBe(DEFAULT_LICENSE_MESSAGES.offline);
    expect(licenseMessagesFor("en-GB")).toBe(DEFAULT_LICENSE_MESSAGES);
  });
});
