# Company device administration

Run these commands from a trusted checkout on an offline administrator computer with Node 24 and project dependencies installed. Use a single authoritative operator directory on an encrypted volume. Keep it outside the repository. Treat the live administrator keys, backup and recovery code as separate secrets.

## Bootstrap

For managed Google sign-in, replace "Example Company" with the exact immutable organization ID from desktop enrollment and use https://sync.b3inbox.com in the cloud endpoint below. An existing profile pinned to another company requires a separate deployment. Choose a new directory and a new file on a separate secure volume. Replace the example paths before running.

```sh
owner=/secure/offline/b3-owner
code=/separate-volume/recovery-code
npx --no-install tsx src/security/admin.ts bootstrap "Example Company" "$owner" "$code"
```

The operator directory contains four files.

| File | Handling |
| --- | --- |
| `admin.json` | Live private signing and recovery keys. Never distribute. |
| `backup.jwe` | Encrypted administrator backup. Store a copy separately from the recovery code. |
| `company.pub` | Signing public key. Pin its exact contents on desktops via an independently trusted channel. |
| `policy.jws` | Signed policy with encrypted key grants. Distribute to employees after enrollment. Membership, scope names, endpoints and permissions are visible. |

A new policy permits no providers or sync modes. It expires in 30 days. Enrollment and revocation keep the existing expiration date. Save the settings below as a private local JSON file. Use the actual HTTPS origin without a trailing slash. When managed sending is required, designate exactly one send-capable endpoint. Set the optional `pin` on an endpoint to match the configured transport certificate pin when applicable.

```json
{
  "modes": ["cloud"],
  "providers": ["claude", "codex"],
  "requireTeam": true,
  "allowExport": false,
  "allowSharedFolders": false,
  "endpoints": [{"mode":"cloud","url":"https://sync.example.com"}]
}
```

```sh
npx --no-install tsx src/security/admin.ts configure "$owner" /secure/settings.json
```

Allowed modes are `peer`, `node`, `cloud`, `github`, `mesh` and `s3`. The latter three require an exact signed endpoint. Use the canonical repository or bucket URL, or the private mesh group identifier. Cloud and coordinator URLs are bare HTTPS origins. Reserve certificate pins for designated peer and node endpoints. A settings file updates only the fields supplied. To renew an expired policy, set `validUntil` to a future Unix timestamp in **milliseconds** and run configure. A signed expiration is checked during policy installation and key access.

## Example with a company bucket and private GitHub

Use these settings with the configure command above. Each new signed policy rotates the content keys. Set `allowExport` to true only for teams allowed to publish reviewed guidance.

```json
{
  "modes": ["s3", "github"],
  "providers": ["claude", "codex"],
  "requireTeam": true,
  "allowExport": true,
  "allowSharedFolders": false,
  "endpoints": [
    {"mode":"s3","url":"https://my-company.s3.eu-central-1.amazonaws.com"},
    {"mode":"github","url":"https://github.com/acme/support-guidance"}
  ]
}
```

GitHub and direct peers cannot issue exclusive claims. With only these modes and `requireTeam` enabled, live sends and resolution are disabled. Direct mesh connections block sending for their shared department even if `requireTeam` is false. Use [the mesh setup](../../docs/mesh.md) for private addresses, TLS fingerprints and transport credentials. For example, use `{"mode":"mesh","url":"https://support.mesh.invalid"}` in endpoints and add `mesh` to modes. Revoke provider credentials and neighbor links separately from device key rotation.

## Approve a device

Obtain the public device JSON from the desktop and confirm the device ID (the full fingerprint) with the employee through a separate trusted channel. The ID covers both public keys. Never accept a device's private keys or copy a desktop identity between computers. Verify employee eligibility for every department and the company-wide channel.

```sh
fingerprint='replace-with-independently-verified-device-id'
scope='["liveagent","https://support.example.com","support"]'
npx --no-install tsx src/security/admin.ts approve "$owner" /secure/device.json "$fingerprint" "$scope"
```

Each scope is one argument containing the exact compact JSON array of connector, canonical host and department. Supply more arguments to grant multiple departments. Approval always grants company-wide access. Reapproval replaces the device's entire department list. It does not grant helpdesk or coordinator credentials.

Distribute the latest `policy.jws` to **all** approved devices after every operation. Use the desktop's company policy settings or provide the absolute policy file path via `B3_POLICY_FILE` and the public signing key contents via `B3_COMPANY_KEY`. Keep the transport access list synchronized separately. Do not rely on a key received together with an untrusted policy for first enrollment.

## Revoke or recover

```sh
npx --no-install tsx src/security/admin.ts revoke "$owner" "$fingerprint"
```

Revoke coordinator access and any applicable helpdesk credentials too. Deliver the new policy promptly to all remaining devices. Old devices can still read data they already possess. A disconnected device may continue to use an older policy until it receives the update or the policy expires.

Each change increments the epoch and rotates all content keys. Plan to republish required knowledge and regenerate unsent drafts after rotation. Never re-send a previously claimed reply without checking its source. HMAC index keys persist per scope so existing send claims keep their identifiers. This also means past members who know those keys can recognize identifiers from the same scope if they see future traffic.

Preserve the most recent signed policy with its epoch in a protected backup. To recover, use a new directory, the encrypted administrator backup, the separate recovery code and the **latest** signed policy. Verify the epoch against the last distributed policy. Never run multiple independent copies of the administrator directory. An older copy can create a conflicting branch that devices will refuse.

```sh
npx --no-install tsx src/security/admin.ts recover /archive/backup.jwe "$code" /archive/policy.jws /secure/recovered-owner
```

Recovery restores signing authority and the keys needed for future rotations. The administrator recovery key can decrypt the scope keys in archived policies. Protect old backups accordingly. This command does not restore lost desktop identities or customer data. If a device loses its keys, revoke the old identity and approve a new one.

## Protocol boundaries

The Node crypto and jose libraries supply Ed25519 signatures, X25519 ECDH-ES grants, AES-256-GCM content encryption and HMAC-SHA-256 opaque identifiers. The JOSE key and signature schemes follow [RFC 8037](https://www.rfc-editor.org/rfc/rfc8037.html). The signed envelope authenticates a device and binds ciphertext to a company, epoch, scope, item ID and source revision. The coordinator remains responsible for record ordering, replay control, send claims and availability. Encryption does not hide traffic patterns, account host or department metadata from that coordinator.

## Phone access

Managed profiles deny phone review by default. Enable `"allowMobile": true` only for organizations that permit selected reply text to appear on a trusted phone. Deploy the updated signed policy to all devices. A phone has no independent company key grant. A running desktop serves only explicitly selected versions within the enrolled device’s account and department scopes. See [private phone setup](../../docs/mobile.md).

Managed devices also require an explicit list in `allowMobileActions` for native writes. Choose any subset of `chat`, `edit`, `approve` and `send`. The user must still opt in for each pairing. The browser remains read-only. To permit relay use set `mobileRelay` to the exact approved WSS endpoint. Omission denies relay access on a newly issued policy. To remove an existing grant, set `allowMobileActions` to an empty array and `mobileRelay` to an empty string. Set `allowMobile` to false to disable all phone sessions. Issue and distribute a new signed policy. Review and remove obsolete permissions before re-enabling.

## Owner-managed knowledge permissions

Run the following on the offline owner computer after enrolling devices. Generate a fresh editor from the current policy for each change. The file contains device names, fingerprints, user IDs and departments. Keep it private. The editor has no network access or signing keys.

```sh
npx --no-install tsx src/security/admin.ts permission-editor "$owner" /secure/offline/roles.html
```

Open the file locally. Check each fingerprint and enter one stable lowercase user ID per person, including all their enrolled devices. Assign the same permissions on every device of the same person. Roles apply independently to the company and each enrolled department of a specific connector and account.

| Role | Read published versions | Submit privately | Publish and approve another user's suggestion |
| --- | --- | --- | --- |
| Reader | Yes | No | No |
| Contributor | Yes | Yes | No |
| Publisher | Yes | No | Yes |

Download and inspect the complete assignment file before applying it. Omitted devices revert to reader. A department grant cannot add membership. Set `allowExport` to true to permit contributions and publishing. Under an assigned role policy, publish through encrypted sharing. The desktop disables separate filesystem skill publishing.

```sh
npx --no-install tsx src/security/admin.ts permissions "$owner" /secure/offline/permissions.json
```

Distribute the updated signed policy to enrolled devices. As with other policy changes, this rotates the keys. Republish active versions and resubmit pending suggestions under the new policy. Update clients together. Older policies without assigned roles default to read-only publication access.

In **Knowledge → Edit knowledge → Share & review**, select the audience. A contributor chooses a publisher's device and submits a version such as `returns-v2`. Send the version name to the reviewer separately. Only the chosen device can open the private suggestion. The reviewer enters the name, opens the suggestion and approves the exact text. Leaving it unapproved keeps it private. Published versions are immutable. Recipients open a version by name and explicitly enable it for future drafts. There is no distributed list of pending items or automatic activation.

## Managed chat channels

On the offline owner computer, run the permission editor command above. In Chat channels, select a department, name a channel and check each approved device. Download the channel file and review all members before signing.

```sh
npx --no-install tsx src/security/admin.ts configure "$owner" /secure/offline/channels.json
```

Distribute the new signed policy to all devices. The hosted service uses managed channels by default. General and ticket conversations are visible to the entire assigned department. Direct messages are for two enrolled devices. Custom channel messages are encrypted to the exact approved device list. The policy itself includes names and device identifiers, so keep channel names non-sensitive. Revocation does not erase previously read messages. Disable a departing employee’s cloud access and rotate the policy immediately.
