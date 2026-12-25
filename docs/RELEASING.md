# Releasing

## How a release is made

Every push to `main` runs `.github/workflows/release.yml`:

1. **Tag.** `github-tag-action` reads the commit messages since the last tag and picks the next [semantic version](https://semver.org/): `feat:` is a minor version, `fix:` a patch, `feat!:` or a `BREAKING CHANGE:` footer a major one. Other commits (`docs:`, `test:`, `chore:`, `refactor:`) make no release and the run ends there.
2. **Draft.** A draft pre-release is created for the tag.
3. **Windows.** electron-builder builds the NSIS installer and the portable exe, signing them when signing is configured (see below), and uploads both to the draft.
4. **Android.** The phone APK is built, signed and uploaded to the draft (see [`mobile/README.md`](../mobile/README.md#release-signing-one-time-setup)).
5. **Publish.** When both uploads succeeded the draft becomes a pre-release.

Run the **Promote Release** workflow (Actions tab, optional tag) to turn a pre-release into the stable, latest release.

## Code signing with Azure Artifact Signing

Windows signing is switched on by a repository **variable**. Until it is set the workflow builds unsigned files, so releases work before the Azure account exists.

### One-time Azure setup

1. Create an Artifact Signing account and a certificate profile, and complete identity validation (Azure portal, *Artifact Signing*).
2. Create an app registration (or user-assigned managed identity) for GitHub and give it the **Artifact Signing Certificate Profile Signer** role on the signing account (or on the certificate profile).
3. Add a federated credential to it for GitHub Actions: organization `dno-ontwikkeling`, repository `claude-command-center`, entity type *Branch*, branch `main`. No client secret is needed.

The federated credential only accepts runs on `main`: with signing on, a manual (`workflow_dispatch`) release started from another branch fails at the Azure login.

### Repository settings

Settings > Secrets and variables > Actions:

| Kind | Name | Value |
|------|------|-------|
| Secret | `AZURE_CLIENT_ID` | the app registration's application (client) ID |
| Secret | `AZURE_TENANT_ID` | your Entra tenant ID |
| Secret | `AZURE_SUBSCRIPTION_ID` | the subscription that holds the signing account |
| Variable | `AZURE_SIGNING_ENDPOINT` | the account's regional endpoint, for example `https://weu.codesigning.azure.net/` |
| Variable | `AZURE_SIGNING_ACCOUNT` | the signing account name (**setting this turns signing on**) |
| Variable | `AZURE_SIGNING_PROFILE` | the certificate profile name |

To switch signing off again, delete the `AZURE_SIGNING_ACCOUNT` variable.

### What gets signed

The signed build adds `build/signing.config.js` to the `build` block of `package.json`. electron-builder then signs each file as it builds it, with an RFC 3161 timestamp from `http://timestamp.acs.microsoft.com`:

- the app exe, every DLL and native module (`.node`) shipped with it, and `elevate.exe`;
- the installer, the uninstaller inside it, and the portable exe.

Not signed: the helper DLLs that NSIS itself unpacks to a temporary folder while the installer or portable exe runs. electron-builder has no way to sign them.

A file that cannot be signed fails the build. Before the upload, `scripts/verify-signatures.ps1` also checks that every program in `dist\win-unpacked`, both exes and the uninstaller have a valid, timestamped signature from the same signer as the app; if not, nothing is uploaded. To check a signed build by hand:

```powershell
.\scripts\verify-signatures.ps1 -DistDir dist
```

The app has no auto-updater and nothing checks the hash of a released file, so signing changes no update behaviour. electron-builder writes `latest.yml` and the blockmap after signing, and the release does not upload them.

Signing replaces the "Unknown publisher" name with your validated identity. SmartScreen may still warn on new downloads until the certificate has built up a reputation.
