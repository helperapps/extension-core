// The shared text (sign-in page, license errors) in every language Helperapps ships. English is the source: the
// defaults next to each interface; catalogs.json holds the rest, keyed by locale, with {app}/{provider}/{status}
// placeholders. Apps pass `signInMessagesFor(locale)` / `licenseMessagesFor(locale)`; one left out stays English.
import type { LicenseMessages } from "../license/messages";
import { DEFAULT_LICENSE_MESSAGES } from "../license/messages";
import type { SignInMessages } from "../ui/messages";
import { DEFAULT_SIGN_IN_MESSAGES } from "../ui/messages";
import catalogs from "./catalogs.json";

export const DEFAULT_LOCALE = "en-US";

type Catalog = Record<string, string>;
const CATALOGS: Record<string, Catalog> = catalogs;

/** Every locale the shared text comes in, English first. */
export const SHARED_LOCALES: readonly string[] = [DEFAULT_LOCALE, ...Object.keys(CATALOGS)];

/**
 * The supported locale for a browser language tag ("de-AT" → "de", "pt" → "pt-BR"), else English. Traditional Chinese
 * stays English rather than showing Simplified characters.
 */
export function pickLocale(tag: string | undefined): string {
  if (!tag) return DEFAULT_LOCALE;
  const [lang = "", ...rest] = tag.replace(/_/g, "-").toLowerCase().split("-");
  if (lang === "zh") return rest.some((p) => p === "tw" || p === "hk" || p === "mo" || p === "hant") ? DEFAULT_LOCALE : "zh-CN";
  if (lang === "pt") return "pt-BR";
  if (lang === "in") return "id"; // old code for Indonesian, still reported by some systems
  return lang in CATALOGS ? lang : DEFAULT_LOCALE;
}

/** The browser's UI language as a supported locale, wherever this runs (pages, background). */
export function browserLocale(): string {
  let tag: string | undefined;
  try {
    tag = (globalThis as { chrome?: { i18n?: { getUILanguage?: () => string } } }).chrome?.i18n?.getUILanguage?.();
  } catch {
    // no extension APIs here
  }
  return pickLocale(tag ?? globalThis.navigator?.language);
}

const fill = (text: string, name: string) => (value: string | number) => text.replaceAll(`{${name}}`, String(value));

/** The sign-in page's text in `locale` (a tag like "de" or "pt-BR"; default: the browser's). */
export function signInMessagesFor(locale: string = browserLocale()): SignInMessages {
  const c = CATALOGS[pickLocale(locale)];
  if (!c) return DEFAULT_SIGN_IN_MESSAGES;
  return {
    title: fill(c.title!, "app"),
    google: c.google!,
    microsoft: c.microsoft!,
    privacy: fill(c.privacy!, "app"),
    terms: c.terms!,
    privacyLink: c.privacyLink!,
    waitingTitle: fill(c.waitingTitle!, "provider"),
    waitingHelp: c.waitingHelp!,
    cancel: c.cancel!,
    doneTitle: c.doneTitle!,
    doneHelp: c.doneHelp!,
    failed: fill(c.failed!, "provider"),
  };
}

/** The license errors in `locale` (default: the browser's). */
export function licenseMessagesFor(locale: string = browserLocale()): LicenseMessages {
  const c = CATALOGS[pickLocale(locale)];
  if (!c) return DEFAULT_LICENSE_MESSAGES;
  return {
    signIn: c["license.signIn"]!,
    unverifiable: c["license.unverifiable"]!,
    unavailable: c["license.unavailable"]!,
    noKey: c["license.noKey"]!,
    notFound: c["license.notFound"]!,
    offline: c["license.offline"]!,
    tooMany: c["license.tooMany"]!,
    server: fill(c["license.server"]!, "status"),
    unexpected: c["license.unexpected"]!,
  };
}
