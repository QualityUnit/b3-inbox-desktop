# Security reports

Report suspected vulnerabilities privately through the repository’s Security tab if available, or through Quality Unit support. Avoid including real ticket content, credentials, unredacted logs or live proof-of-concept links in a public issue.

The desktop is a preview. Test with synthetic accounts first. Keep live writes off during evaluation. Review model provider permissions and data handling, OS credential storage and backup requirements before use. Verify device fingerprints and signing keys independently. See the [security guide](src/security/README.md) and [storage guide](src/storage/README.md).

## Local security verification · 2026-12-27

This is a review of selected controls in the desktop, companion and private cloud working trees. It does not certify a release. The checks used synthetic data, local DynamoDB and a temporary TLS relay. No production tenant or live helpdesk was tested.

| Boundary | Evidence | Remaining release checks |
| --- | --- | --- |
| Desktop | Electron smoke checks sandbox, context isolation, web security and disabled Node integration. Knowledge and phone smoke exercises cover local editing, pairing and revocation. | Repeat on signed packages for each OS. Check disabled production devtools, OS credential store behavior, backups, logs, updates and signing. |
| Agents and helpdesks | Unit tests exercise provider isolation, account scoping and write controls. | Validate actual provider versions and OAuth scopes. Review which messages and evidence each provider receives. Local storage does not prevent data sent to a selected provider from leaving the machine. |
| Mobile | Transport tests and the local relay integration cover pairing, encrypted exchange, edits and revocation. | On physical iOS and Android devices verify cancellation, app switching during biometrics, screen privacy, device lock and expired sessions before enabling sends. |
| Cloud | Integration tests cover workspace separation, owner rotation, idle expiry, SSO, SCIM, send claims and desktop interoperability. | Verify deployed IAM, TLS, logging and retention, restore procedures, billing configuration and availability controls. Check the browser clears expired views and credentials. Review service-visible membership, routing and billing metadata separately from encrypted content. |

Before broader rollout, review dependencies and build provenance, obtain independent security review of the sharing and permission design, and rehearse device loss and account revocation. Keep production credentials and private tickets out of test fixtures.

### Release evidence and independent review

- Follow [desktop distribution verification](docs/desktop-verification.md) and [mobile verification](mobile/README.md). Local artifact checksums matched the existing manifest. The Mac preview lacked a detached signature, the iPhone app was unsigned and the Android APK used a debug certificate. All three failed release verification as expected. No signed release was approved.
- Keep a private evidence record per release with source revisions, immutable build digests, signing identity, test reports, device and deployment evidence, review date and reviewer. Retest after changing the build or environment.
- An independent reviewer should examine the agent and IPC permission boundaries, cross-tenant authorization, data minimization, device loss and recovery, signing provenance and incident response. Record scope, unresolved issues, owners and retest decisions. This internal engineering pass does not constitute that approval.
