# Private peer node

Use a separate coordinator for each company. Route a given helpdesk account and department to exactly one coordinator. This can be an enrolled user's desktop, a separate Node 24 process, or an optional Docker container. Clients contact it directly over TLS 1.3. No broadcast, public rendezvous service or DNS is required. Only literal private IPv4 addresses are accepted, including loopback, RFC 1918 ranges and the 100.64.0.0/10 VPN range. Use a private VPN across sites. The default listen address is 127.0.0.1 and port 7360.

A desktop coordinator must stay awake. If it is unavailable, the peer API fails. Do not disconnect and send locally to work around an outage. A replica has no authority to allocate send claims. Require the approved coordinator in the signed company policy for managed deployments. Prevent manual parallel sends from other software through your operational procedures.

## Initialize once

Use a private directory outside the source tree. Install project dependencies with `npm ci`. The following example generates a dedicated self-signed TLS certificate and private key. Use separate certificates for each node. A TLS certificate is independent of the company signing key and content encryption keys.

```sh
umask 077
mkdir -p "$HOME/b3-private/config" "$HOME/b3-private/state"
openssl req -x509 -newkey rsa:3072 -nodes -days 365 -subj '/CN=b3-private-coordinator' \
  -keyout "$HOME/b3-private/config/key.pem" -out "$HOME/b3-private/config/cert.pem"
export B3_PEER_CONFIG="$HOME/b3-private/config/peer.json"
```

Generate a fresh 32-byte random credential for each device and scope using a password manager or `openssl rand -hex 32`. Put this configuration in the file pointed to by `B3_PEER_CONFIG`. Replace the placeholder, address and paths. Paths must be absolute. Keep the file and key readable only by the node operator. Do not put credentials in the repository, command arguments, screenshots or logs.

```json
{
  "address": "127.0.0.1",
  "port": 7360,
  "cert": "/absolute/private/config/cert.pem",
  "key": "/absolute/private/config/key.pem",
  "db": "/absolute/private/state/coordinator.sqlite",
  "grants": [
    {
      "agent": "agent-01",
      "token": "<unique-device-token>",
      "host": "https://desk.example.com",
      "scope": "support"
    }
  ]
}
```

The host and scope must match the account and department IDs exactly. Use a distinct agent identifier per device. A normal grant allows access to all encrypted drafts and knowledge in that scope and can claim drafts. The node sees account, scope, agent labels, opaque identifiers, timestamps and status. It validates the encrypted envelope structure. Enrolled clients authenticate and decrypt the contents. Do not give the node user decryption keys. Protect the node, its configuration and backups, including metadata and bearer credentials.

```sh
npx tsx src/peer/start.ts init
npx tsx src/peer/start.ts serve
```

Distribute the printed lowercase SHA-256 certificate fingerprint over a trusted channel. Pin the exact origin and fingerprint in the company policy. Each agent needs its own credential, authorized device keys and the matching signed policy. Use the actual VPN or LAN address in the configuration for remote access. Allow inbound connections only from approved clients. Never expose the port through a public proxy or port forward.

To host on a desktop instead, initialize once and start the desktop process with the same `B3_PEER_CONFIG` environment variable. Do not also run `serve`. With the variable unset the desktop does not start a listener.

## Docker

Build from the repository root. This example uses a private bridge and only publishes to host loopback. Change the JSON paths to `/config/cert.pem`, `/config/key.pem`, `/state/coordinator.sqlite` and the listen address to `172.30.77.2`, the container's address. Choose an unused subnet. Run as a non-root user with the host file permissions needed to read the config and write state.

```sh
docker build -t b3-peer:local .
docker network create --subnet=172.30.77.0/24 b3-private
run_peer() {
  docker run --rm --user "$(id -u):$(id -g)" --read-only --cap-drop=ALL \
    --security-opt=no-new-privileges --network b3-private --ip 172.30.77.2 \
    --mount "type=bind,src=$HOME/b3-private/config,dst=/config,readonly" \
    --mount "type=bind,src=$HOME/b3-private/state,dst=/state" \
    -p 127.0.0.1:7360:7360 b3-peer:local "$@"
}
run_peer init
run_peer serve
```

Use `https://127.0.0.1:7360` on this host. For other desktops, bind the published port only to your private VPN address and use that HTTPS origin in the policy. Keep the same persistent state directory across container upgrades. Run `init` only for a new node.

## Optional knowledge replica

Add a separate grant on the coordinator with `"packagesOnly": true` and its own token. Use it only as a pull credential on a second node. Initialize this second node with its own certificate, distinct state path, normal local reader grants and the following additional fields in its configuration.

```json
{
  "role": "replica",
  "sources": [
    {
      "url": "https://10.0.1.12:7360",
      "pin": "<coordinator-certificate-fingerprint>",
      "token": "<dedicated-package-pull-token>",
      "host": "https://desk.example.com",
      "scope": "support"
    }
  ]
}
```

A package feed includes the selected department and company-wide encrypted guidance. Each replica pulls up to eight immutable encrypted knowledge versions per source at startup and every 30 seconds. Progress is transactional and resumes after restart. A replica accepts only reads of known package handles on the peer API. There is no automatic desktop failover. It cannot serve ticket drafts, accept edits, claim replies or be promoted in place. A disconnected replica may lag. Unpublishing or rotating keys does not erase historical ciphertext. Manage replica retention and backups accordingly.

## Revocation and recovery

Remove the device grant from every relevant configuration and restart those processes. Remove the device from the company policy and rotate the affected keys and any leaked credentials. Revocation cannot recall copies already downloaded.

Use local durable storage. The database is bound to the exact certificate fingerprint and node role. A missing, empty or mismatched database stops startup. Never initialize a replacement coordinator with an existing certificate or clone a running coordinator. Before certificate expiry or storage replacement, stop writes, take a consistent offline snapshot, and plan a controlled migration. This pilot does not automate certificate rotation or failover. A stale backup may lack recent claims. Reconcile outstanding and interrupted actions against the helpdesk before reopening writes. Never automatically retry a send with an unknown outcome.
