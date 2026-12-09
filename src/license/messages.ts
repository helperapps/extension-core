/**
 * What the license client says to users. English by default; apps pass their own (translated, with the product's
 * name) to createLicenseService and licenseApi.
 */
export interface LicenseMessages {
  /** No signed-in account. */
  signIn: string;
  /** The server's token doesn't verify with the key this version ships. */
  unverifiable: string;
  /** This build has no OAuth client. */
  unavailable: string;
  /** Activate was given an empty key. */
  noKey: string;
  /** Restore found no license for the account. */
  notFound: string;
  /** The license server couldn't be reached. */
  offline: string;
  /** 429 from the server. */
  tooMany: string;
  /** Any other error without a message of its own. */
  server: (status: number) => string;
  /** The server answered with something that isn't a grant. */
  unexpected: string;
}

export const DEFAULT_LICENSE_MESSAGES: LicenseMessages = {
  signIn: "Sign in to use Pro. Free keeps working either way.",
  unverifiable: "The license server sent a token this version can't verify. Update the extension.",
  unavailable: "Pro isn't available in this build.",
  noKey: "Enter the license key from your purchase email.",
  notFound: "No Pro license found for this account. Enter your license key instead.",
  offline: "Couldn't reach the license server. Check your connection and try again.",
  tooMany: "Too many attempts. Wait a minute and try again.",
  server: (status) => `License server error (${status}).`,
  unexpected: "Unexpected response from the license server.",
};
