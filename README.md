# @helperapps/extension-core

What Helperapps' browser extensions (Tippani, Hoplink) share:

- **Sign-in providers** behind one interface, `AuthProvider` (`src/cloud/provider.ts`):
  - Google: the Chrome profile's account (`browserIdentity`), or a pop-up where the browser has no `getAuthToken`, as in Edge (`webAuthIdentity`).
  - Microsoft: work, school and personal accounts, through a PKCE pop-up (`microsoftProvider`). There is no MSAL.
- **Cloud storage for sync** behind `CloudStorage`: the Drive app data folder (`googleDrive`) and the OneDrive app folder (`oneDrive`).
- **License client**: verifies the server's signed token (`checkLicenseToken`), calls the license server (`licenseApi`), and runs Pro (`createLicenseService`).

Each app keeps its own sync merge, UI and config, and passes the config in. The config covers the product, license server URL, public key and OAuth client IDs.

TypeScript source with no build step: the apps' bundlers compile it. Install it pinned to a tag:

    bun add -d github:helperapps/extension-core#v0.1.0

## Microsoft app registration (Entra)

- Supported accounts: any organizational directory, plus personal Microsoft accounts (`common`).
- Platform: **Single-page application**, with each extension's redirect URL `https://<extension id>.chromiumapp.org/`. The token endpoint only accepts an extension's cross-origin requests from this client type.
- API permissions (delegated): `openid`, `profile`, `email`, `offline_access`, and `Files.ReadWrite.AppFolder`, which is asked for only when sync is turned on.
- Publisher verification needs an MPN ID. Without it, users in other tenants see "unverified", and many organizations block consent to unverified apps.

    bun test
    bun check
