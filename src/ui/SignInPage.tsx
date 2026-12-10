// The shared sign-in page (owner, 2026-12-10; design: canvas "Helperapps sign-in", board "Sign-in window"): the same in
// every Helperapps extension, only the app's name changes. Two provider buttons and the states of one try: waiting
// for the provider's window, signed in (the window closes itself), didn't finish. Each app serves it as an extension
// page in a pop-up window (openSignInWindow) and imports "@helperapps/extension-core/ui/signin.css" once.
import { useEffect, useRef, useState } from "react";
import type { ProviderId } from "../cloud/provider";

export interface SignInMessages {
  title: (app: string) => string;
  google: string;
  microsoft: string;
  /** What the app sees of the account, under the buttons. */
  privacy: (app: string) => string;
  terms: string;
  privacyLink: string;
  waitingTitle: (provider: string) => string;
  waitingHelp: string;
  cancel: string;
  doneTitle: string;
  doneHelp: string;
  failed: (provider: string) => string;
}

export const DEFAULT_SIGN_IN_MESSAGES: SignInMessages = {
  title: (app) => `Sign in to ${app}`,
  google: "Sign in with Google",
  microsoft: "Sign in with Microsoft",
  privacy: (app) => `${app} gets your name and email address, nothing else.`,
  terms: "Terms",
  privacyLink: "Privacy",
  waitingTitle: (provider) => `Finish in the ${provider} window`,
  waitingHelp: "Pick your account there. This page carries on by itself when you’re done.",
  cancel: "Cancel",
  doneTitle: "You’re signed in",
  doneHelp: "This window closes in a moment.",
  failed: (provider) => `Sign-in didn’t finish. The ${provider} window was closed, or you’re offline. Try again.`,
};

const PROVIDER_NAME: Record<ProviderId, string> = { google: "Google", microsoft: "Microsoft" };

export interface SignInPageProps {
  /** The app's name, as users know it: "Tippani". */
  appName: string;
  /** The line under the title: what signing in gives, in the app's words. */
  lead: string;
  /** The providers this build can sign in with (ProviderChoice.available). */
  providers: readonly ProviderId[];
  /**
   * The provider's sign-in (ProviderChoice.signIn, then the account). The account when it worked; null or a throw
   * when it didn't finish.
   */
  signIn: (provider: ProviderId) => Promise<{ email: string | null; name: string | null } | null>;
  links?: { terms: string; privacy: string };
  messages?: Partial<SignInMessages>;
  /** Called a moment after a sign-in works; closes the window by default. */
  onDone?: () => void;
  /** How long "You're signed in" shows before onDone. */
  doneAfterMs?: number;
}

type Step = { at: "choose"; failed?: ProviderId } | { at: "waiting"; provider: ProviderId } | { at: "done"; who: string };

export function SignInPage({ appName, lead, providers, signIn, links, messages, onDone = () => window.close(), doneAfterMs = 1500 }: SignInPageProps) {
  const m = { ...DEFAULT_SIGN_IN_MESSAGES, ...messages };
  const [step, setStep] = useState<Step>({ at: "choose" });
  // Cancel can't stop the provider's window: a later answer to a cancelled try is ignored.
  const attempt = useRef(0);

  useEffect(() => {
    if (step.at !== "done") return;
    const t = setTimeout(onDone, doneAfterMs);
    return () => clearTimeout(t);
  }, [step.at, onDone, doneAfterMs]);

  const start = (provider: ProviderId) => {
    const mine = ++attempt.current;
    setStep({ at: "waiting", provider });
    void signIn(provider).then(
      (account) => {
        if (mine !== attempt.current) return;
        setStep(account ? { at: "done", who: account.email ?? account.name ?? "" } : { at: "choose", failed: provider });
      },
      (e: unknown) => {
        console.warn("[sign-in]", e);
        if (mine === attempt.current) setStep({ at: "choose", failed: provider });
      },
    );
  };
  const cancel = () => { attempt.current++; setStep({ at: "choose" }); };

  return (
    <main className="ha-signin">
      <div className="ha-brand"><Mark />helperapps</div>
      {step.at === "waiting" ? (
        <section className="ha-center" aria-live="polite">
          <span className="ha-spinner" role="status" aria-label={m.waitingTitle(PROVIDER_NAME[step.provider])} />
          <h1 className="ha-title-sm">{m.waitingTitle(PROVIDER_NAME[step.provider])}</h1>
          <p className="ha-lead">{m.waitingHelp}</p>
          <button type="button" className="ha-cancel" onClick={cancel}>{m.cancel}</button>
        </section>
      ) : step.at === "done" ? (
        <section className="ha-center" aria-live="polite">
          <span className="ha-check" aria-hidden="true"><svg width="24" height="24" viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" /></svg></span>
          <h1 className="ha-title-sm">{m.doneTitle}</h1>
          {step.who && <p className="ha-lead">{step.who}</p>}
          <p className="ha-small">{m.doneHelp}</p>
        </section>
      ) : (
        <section className="ha-choose">
          <h1 className="ha-title">{m.title(appName)}</h1>
          {step.failed
            ? <p className="ha-alert" role="alert"><AlertIcon />{m.failed(PROVIDER_NAME[step.failed])}</p>
            : <p className="ha-lead">{lead}</p>}
          <div className="ha-buttons">
            {providers.includes("google") && <button type="button" className="ha-google" onClick={() => start("google")}><GoogleLogo />{m.google}</button>}
            {providers.includes("microsoft") && <button type="button" className="ha-microsoft" onClick={() => start("microsoft")}><MicrosoftLogo />{m.microsoft}</button>}
          </div>
          <p className="ha-foot">{m.privacy(appName)}
            {links && <><br /><a href={links.terms} target="_blank" rel="noreferrer">{m.terms}</a> · <a href={links.privacy} target="_blank" rel="noreferrer">{m.privacyLink}</a></>}
          </p>
        </section>
      )}
    </main>
  );
}

/** Helperapps' mark: two chevrons and a dot. */
function Mark() {
  return (
    <svg width="26" height="26" viewBox="0 0 32 32" aria-hidden="true">
      <path d="M11 10.5l-5.5 5.5 5.5 5.5M21 10.5l5.5 5.5-5.5 5.5" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx="16" cy="16" r="2" className="ha-dot" />
    </svg>
  );
}

function AlertIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" aria-hidden="true">
      <circle cx="10" cy="10" r="8" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path d="M10 6v5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      <circle cx="10" cy="14" r="1.1" fill="currentColor" />
    </svg>
  );
}

/** Google's "G", unchanged (Google's sign-in branding rules). */
function GoogleLogo() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}

/** Microsoft's four squares, unchanged (Microsoft's sign-in branding rules). */
function MicrosoftLogo() {
  return (
    <svg width="18" height="18" viewBox="0 0 21 21" aria-hidden="true">
      <rect width="10" height="10" fill="#F25022" />
      <rect x="11" width="10" height="10" fill="#7FBA00" />
      <rect y="11" width="10" height="10" fill="#00A4EF" />
      <rect x="11" y="11" width="10" height="10" fill="#FFB900" />
    </svg>
  );
}
