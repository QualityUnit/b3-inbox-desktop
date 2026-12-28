# Department chat and calls

Open **Security & sync** in the desktop app. Enroll each device with the organization, grant the exact same help desk, account and department scope, and connect an approved team transport. Open **Team chat** to opt in separately for each account. Enable voice and video separately. The desktop has no public chat directory. Each enrolled device is an identity, so use recognizable device names and check the enrolled devices before sharing.

## Select a transport

- **Mesh** works without a permanent host. Set `"chat": true` in the private mesh configuration on each participating device. Use the existing pinned, mutually configured peer links. Chat is pulled over those links. Devices need overlapping online time and a path between them.
- **Peer or company node** uses the existing pinned coordinator. Set `"chat": true` in its configuration. Replicas and package-only tokens cannot participate. The coordinator must be reachable to deliver new events.
- **Hosted or self-hosted cloud** uses the team origin and an individual bearer credential. Enable the separate `POST /v1/chat` route on the server. The cloud service has its own setup guide in `docs/chat.md`. The current release uses HTTPS polling. With chat enabled, the active inbox checks for activity about every 15 seconds, or every three seconds with chat open. Presence updates run about every 30–45 seconds. Both can generate usage charges even without a call. No media subscription is required.
- S3 and GitHub alone do not provide chat or signaling. Keep those credentials separate from live communication services.

## Privacy and retention

Each message uses a signed, encrypted department envelope. Direct messages, private groups and call signaling also use recipient-specific encryption. A teammate outside the room cannot read the private contents. Department members may observe recipient identifiers in the inner envelope. The coordinator can see account, department, event type, timing, sizes and opaque identifiers. Removing a member requires issuing and distributing a new signed policy. A new epoch uses fresh keys and a new local chat scope. This does not revoke previous copies.

Company policy accepts optional `allowChat`, `allowCalls`, `allowRelay` and `chatRetentionDays` settings. Set the first three to false to prohibit the corresponding features. Choose 1–90 days. The local history is encrypted, shows up to 500 recent events and is cleared for the current scope when chat is disabled. Messages still retained by other devices or a server can reappear when reconnected. Mesh and peer buffers hold at most 2,000 envelopes or 16 MiB in RAM. Presence and call signaling expire within 90 seconds and are excluded from local history. Cloud retention is also capped by the server.

**Discuss with team** opens an internal thread for a ticket in the connected department. The ticket ID is shared when posting. The subject, customer conversation and reply draft are not automatically copied. Recipients can read whatever you type. These messages cannot send a help desk reply.

When policy permits export, attachments up to 12 KiB can be shared. Downloads use a native save dialog and default to a .bin extension. Treat received files as untrusted. Select up to 30 messages in one conversation and confirm before sending their text to the configured AI agent for a summary or proposed Markdown guide. Review it before copying into Knowledge. Chat is never automatically indexed or published.

## Calls

Call up to five other devices. The host must remain connected. Participants explicitly accept invitations and approve media capture. Share one window or screen at a time. Calls use direct WebRTC links with one connection per pair. There is no built-in recording, central media mixer or hosted meeting service. Direct connections may reveal network addresses to participants. Test on your networks before rollout.

No external ICE servers are contacted by default. For networks that need traversal, configure operator-controlled STUN or TURN servers using `B3_CHAT_ICE_SERVERS`, a JSON array of RTCIceServer entries. Use short-lived credentials. Alternatively, cloud administrators can enable the managed TURN integration for specific workspaces. Users must opt in and the app requests temporary credentials when joining or starting a call. TURN traffic may cost money. A relay does not guarantee that peer addresses are hidden. Keep the desktop open to receive invitations. Closing the chat panel ends active media.

## Attended assistance (experimental)

The desktop starts in view-only mode. Sharing a window never grants input. In a one-to-one call the Mac owner can share an entire single display and grant either mouse input, or mouse and keyboard input, to the enrolled device in the call. Confirm the device identifier with the person you trust. The organization must first set `allowRemoteControl: true` in its signed policy, distribute that policy and allow calls. The Mac must already have Accessibility permission. Use a dedicated signed build for testing. Do not grant Accessibility to a generic development runtime. Windows and Linux can act as viewers but cannot host control. Group calls remain view-only.

After native confirmation, switch to another application. The other participant clicks **Start controlling** and clicks inside the video. A grant lasts up to five minutes. Return to b3.inbox, use the menu bar stop control, or press Command-Shift-Escape to revoke input. Stop sharing to end video capture as well. A permission change requires fresh confirmation. Leaving, losing connectivity, losing heartbeats, locking, sleep or display changes revoke input. The interaction supports pointer movement, primary clicks, drag, scroll, individual characters and common editing keys. No modifier chords, remote file transfer, clipboard sync or unattended login. The Mac menu bar, Dock and b3.inbox windows are excluded from pointer control.

**Only share with trusted people.** A person who can use your desktop may access private information, change files, or act as you in other apps. Even a mouse-only grant can cause significant changes. Close sensitive apps first. Viewers can record or photograph a screen. Stopping control alone does not hide the screen. No configuration can make this risk-free.

WebRTC carries the screen as video and interactive input on a DTLS-protected data channel bound to the same connection. No input is sent through the chat history. A relay may still observe connection metadata. Data saver requests up to 1280 × 800 at 5 fps and a shared video budget of 300 kbps, excluding audio and overhead. These are targets subject to browser support. Verify actual quality and latency on representative networks before deployment.
