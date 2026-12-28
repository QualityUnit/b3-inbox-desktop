# Phone review and actions

Phone access is off by default. The computer must be awake and running b3.inbox. Helpdesk credentials, company keys and AI agent logins stay on the desktop. Subjects and replies can contain personal data. Only pair with a phone you trust.

| Client | Connection | Capabilities |
| --- | --- | --- |
| Browser | Private HTTPS | View selected subjects and replies |
| [iOS or Android](../mobile/README.md) | Private HTTPS | View plus explicitly granted actions |
| iOS or Android | Encrypted WebSocket relay | Same permissions over an outbound connection from each device |

## Pair and review

1. Configure at least one connection below. Start in demo mode. Open **Security & sync → Phone review** and choose the connection.
2. Select up to ten saved replies from one account. For native pairing, choose any additional permissions for this session. All actions start disabled. Company policy may limit them further.
3. Scan the code in the native app after biometric authentication, or use the phone camera for a browser QR. Treat the QR as a secret. Check the destination. Verify the six digits on both screens before confirming on the desktop. Both steps must finish within two minutes. A new code invalidates any previous session.
4. Review the reply and subject. **Ask AI to revise** sends an instruction to the desktop's configured agent. That provider can receive ticket context. **Edit** replaces the reply. A phone can follow changes it made itself. Other edits require selecting the revised draft again.
5. **Approve** uses the paired desktop's team identity. Hosted review requires an eligible different agent. **Send** can deliver real messages when account writes are enabled. Verify all selected versions in the confirmation screen before authenticating. Batch actions can complete partially. After any interruption, check each result on the desktop and in the helpdesk before trying again.
6. Revoke on the computer when finished. Desktop lock, sleep, account changes or session expiry also stop access. Revocation cannot recall a request already dispatched. The native app requires biometric authentication at unlock and confirmation. A modified client holding the QR and an approved session could bypass local UI prompts. Only grant the actions you are prepared to delegate.

## Optional encrypted relay

The relay allows pairing without opening a desktop port or setting up a LAN certificate. Use a configured private relay service with a dedicated desktop token. Set `B3_MOBILE_RELAY_CONFIG` to an absolute path outside the repository, restrict the file to your OS account, and restart b3.inbox. Use the actual relay endpoint and a unique high-entropy 43–128 character base64url token.

```json
{"relay":"wss://relay.example.org/v1/mobile","token":"REPLACE_WITH_DEDICATED_RELAY_CREDENTIAL"}
```

For the serverless pilot use `wss://relay.b3inbox.com/mobile` with a separately provisioned credential. The hosted clients split encrypted messages into 24 KiB fragments and reassemble them before authentication. The phone retains a session-only copy of the last listing. To reduce traffic the desktop rereads the current drafts and permissions on every poll and can confirm an exact match inside the encrypted reply. Disconnecting clears the copy. The relay uses temporary routing records and counters. It cannot provide offline access.

The desktop registers a fresh random room. The QR carries an independent 32-byte encryption key to the phone. The relay forwards TweetNaCl secretbox ciphertext and sees room identifiers, timing, sizes, IP addresses and the desktop relay credential. It has no application message storage. Each frame uses a fresh random prefix, a direction and a sequence number. The phone verifies a fresh pairing challenge. Neither endpoint resumes a closed room. A room lasts at most 15 minutes from phone connection and may close sooner under traffic limits. Disable sensitive logging at the TLS proxy. See the private cloud repository's mobile relay guide for deployment instructions.

## Direct private HTTPS

1. Choose the desktop’s private IPv4 address on a trusted LAN or VPN. The listener accepts RFC 1918 addresses and the shared VPN range 100.64.0.0/10. Loopback is suitable only for local testing.
2. Use a dedicated hostname that resolves to this address on the phone, or the private IP itself. Obtain a TLS certificate from a CA trusted by the phone. The leaf certificate must have the corresponding DNS or IP subject alternative name. The desktop validates its name, dates and key pairing. The phone verifies the chain. Never ignore a certificate warning.
3. Save the PEM certificate chain (leaf first), matching private key and JSON configuration outside the repository. Restrict key and configuration access to the desktop user. The server requires TLS 1.3. Give this service its own trusted hostname or IP since browser cookies are shared across ports on the same host.
4. Allow the chosen TCP port only from the phone or trusted VPN range in the desktop firewall. Do not expose it through port forwarding, proxies or public tunnels. The listener rejects forwarded headers and mismatched hosts.
5. Set `B3_MOBILE_CONFIG` to the absolute configuration file path in the environment launching b3.inbox. Restart the desktop. Unset the variable and restart to remove the listener.

Example configuration with a private DNS name and nonstandard port follows. Replace all example values with the local deployment details. Use an HTTPS origin without a trailing slash, path or query. Its port determines the listener port and defaults to 443.

```json
{
  "address": "10.1.2.3",
  "origin": "https://phone-review.example.org:8460",
  "cert": "/private/b3/mobile-chain.pem",
  "key": "/private/b3/mobile-key.pem"
}
```

The browser gets a Secure, HttpOnly, SameSite=Strict cookie. The native app receives an in-memory bearer token. Browser replies refresh about every 15 seconds and clear when hidden. The server rejects new reads after revocation, but already received text may remain until refresh. No client can guarantee erasure of screenshots or copied data.

## Managed deployments

See [device policy](../src/security/README.md#phone-access). For validation run `npm test`, `npm run build`, `npm run smoke` and `npm run smoke:phone` on the desktop. The last test uses a phone-sized Chromium window. Verify biometric prompts, camera, background locking and TLS on enrolled hardware before using customer accounts.
