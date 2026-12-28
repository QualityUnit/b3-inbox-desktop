# Desktop distribution verification

Private preview builds remain separate from release approval. A preview has no detached release signature and must fail `npm run verify:desktop`. The packaging scripts check the application identity, native SQLite module, desktop binary and runtime file list. They omit test bundles such as `dist/phone-test.cjs`.

## Release operator

Use a trusted checkout at the intended version on the matching target OS and architecture. Obtain the expected publisher identity and release public key independently of the archive. Keep private keys outside the build environment.

1. Complete platform signing, timestamping and any notarization before archiving the final application. Preserve the desktop layout and artifact names used by the packaging scripts. Keep the final archive in `artifacts/`.
2. Run `node scripts/desktop-manifest.cjs`. Its standard output is the signing input, a single UTF-8 JSON line with the target filename, checkout version and SHA-256 digest. Preserve the terminating LF byte. This command only calculates the manifest.
3. Have the authorized release signer validate the source, provenance and archive, then supply a raw 64-byte Ed25519 signature over those exact bytes as `<archive>.sig`. The verifier reconstructs the manifest from the final archive and checkout.
4. Set `B3_RELEASE_PUBLIC_KEY` to the independently pinned base64 DER SubjectPublicKeyInfo. On macOS also set `B3_APPLE_TEAM_ID`. On Windows set `B3_WINDOWS_SIGNER_SHA256` to the 64 hexadecimal digits of the SHA-256 fingerprint of the publisher certificate.
5. Run `npm run verify:desktop` on each target. Require a zero exit and retain the digest it prints. Distribute only the verified bytes. A new archive, version, architecture or platform requires a new signature.

The verifier checks a private copy before extraction. It checks macOS code signing, the bundle identifier and team, Gatekeeper assessment and the stapled ticket. Windows additionally requires a valid timestamped Authenticode signature on the launcher with a matching certificate. Linux relies on the detached archive signature. The verifier never launches the archived application.

This is a manual gate. The private test workflow does not approve or publish releases. Track approved versions separately and perform native launch, credential storage, rollback and update checks on supported systems.

## Signed update notifications

Packaged desktops check for updates only when the operator sets both `B3_UPDATE_ORIGIN` (an HTTPS origin without a trailing slash) and `B3_RELEASE_PUBLIC_KEY` (the same independently pinned key as the release verifier). The first check runs after 15 seconds and repeats daily while open. Use Updates → Check for signed updates for a manual check. Without those settings there is no update request. Keep signing keys outside the build environment.

Publish the archive at the root of the configured origin. Beside it publish the exact output from `node scripts/desktop-manifest.cjs` as `<archive>.json` including the trailing newline, and the raw 64-byte signature as `<archive>.sig`. The client checks the signature, OS, CPU architecture and increasing numeric major.minor.patch version before offering a download. It rejects redirects, oversized payloads and checksum mismatches. An accepted download goes into a separate directory under Downloads with its signed manifest. The app does not extract, execute or install it. Verify the native signature and follow the installation instructions for your platform. Remove staged downloads separately when clearing local data.

## Private regression runs

Run `npm run verify:private` on a desktop with an unlocked credential store. It builds from source, runs the test suite, then exercises onboarding, knowledge editing, selective backtests, a 10,000-row list, deletion and phone review in disposable profiles. For the native companion run `npm run verify:private` under `mobile/`. This produces Android and iOS JavaScript bundles. Physical devices, signed installers and update hosting require separate validation.
