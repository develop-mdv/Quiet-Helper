# Windows release signing

Quiet Helper v0.2.0 (stable) and v0.3.0-beta.1 (prerelease) were shipped without an embedded Authenticode signature. The full published binaries were downloaded and their SHA-256 values matched GitHub's published digests. Both PE security directory entries had zero offset and zero size. They were not executed.

| Release | SHA-256 |
| --- | --- |
| v0.2.0 | `923da183f72344d0d2d6e64f5e7e50725266d64e2a0fde1fa0f069584d775315` |
| v0.3.0-beta.1 | `875121867d2dd3351a30e745622c3e1ca3979c37631cf3a5778a735cdf795541` |

A trusted Authenticode code-signing certificate identifies the verified publisher; it does not guarantee immediate Microsoft SmartScreen reputation. Do not instruct users to disable security features, and do not distribute a self-issued signing certificate as a substitute for public trust.

## Setup before a new public release

1. Obtain a publicly trusted code-signing service/certificate in the actual publisher's identity. Check CA eligibility and supported hardware-backed or cloud signing against your country and applicant type. The website HTTPS certificate is not a code-signing certificate.
2. Configure a GitHub Actions environment named `windows-release-signing` with protections appropriate for your GitHub plan (restrict permitted release tags and review access). Set its variable `WINDOWS_SIGNING_PUBLISHER_SUBJECT` to the exact approved certificate subject as returned by Windows (a public value; do not copy private keys into a Git repository).
3. Integrate the chosen CA for the locally locked electron-builder 26.15.3. The workflow accepts electron-builder's standard encrypted `CSC_LINK` and `CSC_KEY_PASSWORD` secrets if the CA explicitly supports this credential form. Many modern code-signing certificates require hardware-backed keys, a cloud signer, or the CA's dedicated signing tool. Do not export hardware-held private keys. For a service which needs a custom signer, use the v26 `win.signtoolOptions.sign` integration or `win.azureSignOptions` only if eligible; install/authenticate the provider in the protected signed-build step and scope secrets to that step. This provider-specific integration is **not yet configured**; without it the tag workflow intentionally fails.
4. Sign and timestamp both executable and NSIS installer as part of the electron-builder build. Do not modify the files after signing. The workflow forces code signing, then checks the exact embedded signatures (Windows Valid status, expected publisher, signing timestamp) and creates a SHA256SUMS.txt for the installer. Missing or invalid signatures fail the job before the release artifact exists. Ordinary unsigned developer/PR smoke builds remain separate.
5. The tag must match both package version and package-lock version. Review the release track before tagging. For the current 0.3.0-beta.1 code, the next patch of the prerelease sequence would be v0.3.0-beta.2, not a stable v0.3.0 or a v0.2.1 made from beta code. Prerelease drafts remain marked prerelease and are not the latest stable download. Public publication and website link changes are separate manual review steps.
6. Review the signed draft and installer hash. Verify the SHA256SUMS.txt against the published asset again after publication, check `Get-AuthenticodeSignature` on a clean Windows machine, and only then update public website links. No existing release asset should be replaced silently.

Official references: [electron-builder v26 Windows code signing](https://www.electron.build/v26/docs/features/code-signing/code-signing-win/), [Microsoft SmartScreen reputation](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation), [Get-AuthenticodeSignature](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.security/get-authenticodesignature).
