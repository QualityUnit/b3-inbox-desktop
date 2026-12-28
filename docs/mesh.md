# Direct device mesh

Use this optional mode when teammates want to exchange drafts and immutable guidance directly over a private LAN or VPN. Every device keeps its own log and contacts only its explicitly configured neighbors. No always-on coordinator is required. Devices need overlapping periods online, possibly through a third teammate. There is no public relay, automatic discovery or DNS lookup for the mesh name.

**Mesh is for drafting only.** An offline device cannot guarantee exclusive delivery, so the mesh has no send, resolve or claim operation. Use the original helpdesk for delivery and check the latest conversation first. A designated [peer node](peer-node.md) is a separate option for teams that need coordinated send claims.

## Configure each device

1. Enroll the device in the company policy with access to the intended account and department. Use the same logical mesh URL on all participants, such as `https://support.mesh.invalid`. The lowercase name is an identifier. It is never a network endpoint.
2. On each device create a private directory outside the repository. Generate a distinct TLS certificate and key. Restrict access to the operating system account running the desktop app.

```sh
umask 077
mkdir -p "$HOME/b3-mesh"
openssl req -x509 -newkey rsa:3072 -nodes -days 365 -subj '/CN=b3-mesh' \
  -keyout "$HOME/b3-mesh/key.pem" -out "$HOME/b3-mesh/cert.pem"
openssl x509 -in "$HOME/b3-mesh/cert.pem" -outform DER | openssl dgst -sha256
```

3. Exchange the lowercase 64-character certificate fingerprints through a trusted channel. Generate two separate random tokens per link with `openssl rand -hex 32`. Device A's `token` is B's `acceptToken`. B's `token` is A's `acceptToken`. Use a different pair for each neighbor and deliver them privately.
4. Save the following JSON as a private file, replacing all placeholders. Paths must be absolute. Set `B3_MESH_CONFIG` to that file's absolute path in the environment of the desktop process and launch it. Without this variable no mesh listener starts.

```json
{
  "url": "https://support.mesh.invalid",
  "host": "https://desk.example.com",
  "scope": "support",
  "address": "10.8.0.11",
  "port": 7361,
  "cert": "/private/path/cert.pem",
  "key": "/private/path/key.pem",
  "db": "/private/path/mesh.sqlite",
  "peers": [
    {
      "url": "https://10.8.0.12:7361",
      "pin": "<neighbor certificate fingerprint>",
      "token": "<A to B token>",
      "acceptToken": "<B to A token>"
    }
  ]
}
```

5. On the other device swap the private addresses, point to its own files, pin the first device's certificate and reverse the token pair. Restart after any change. The listener defaults to loopback on port 7361. Use a private IPv4 address, restrict the firewall to trusted participants and avoid public forwarding. Peers authenticate the pinned TLS 1.3 endpoint before sending their bearer credential.
6. Select mesh sharing for the intended inbox using the exact logical URL, canonical host and department ID. This implementation supports one configured mesh and scope per process, with up to 32 direct neighbors. Use a dedicated store for each group. All participants receive all encrypted records in this scope, including published company guidance. Company guidance still requires a shared route to propagate to another mesh.

## Synchronization and conflicts

The local replica accepts changes while disconnected. Each neighbor is polled at startup and every eight seconds. A round fetches up to four pages of eight changes from each neighbor. Cursors advance in the same SQLite transaction as the corresponding changes. A neighbor can forward received records, and repeated events are deduplicated. Reachability shows the result of the last pulls and does not guarantee every offline change has arrived.

Each draft version points to its known parents. After concurrent edits, peers choose the same primary version by history depth and then event hash. They preserve the other branches for comparison. Saving after review explicitly merges those branches. If any branch changed since review, the save is rejected. More than eight alternatives block the operation for manual review. A source invalidation retires that ticket revision. Reusing an immutable guidance name in the same key epoch is rejected. If two offline agents independently publish that name, publish again under a fresh name.

## Data handling

The mesh replicates sealed bodies, opaque ticket handles and routing metadata. Scope, host, device attribution, timestamps and version relationships are visible. Application-level encryption authenticates the contents when read. Peer operators are trusted for availability, attribution, history and retirement metadata. Give link credentials only to trusted teammates. An authorized peer could withhold, replay or corrupt metadata.

The log retains encrypted history, including old revisions, to support offline catch-up. No automatic pruning or remote deletion is provided. Use encrypted local storage. To remove a member, revoke policy access, rotate relevant keys, remove its links on every neighbor and restart those devices. This cannot recall downloaded data. Protect backups and avoid running two live copies of the same device identity.
