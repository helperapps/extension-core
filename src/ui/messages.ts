// The sign-in page's text, English (no React here, so the main entry can translate it: see i18n).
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
