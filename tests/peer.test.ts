import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { once } from 'node:events'
import { createServer } from 'node:tls'
import { tmpdir } from 'node:os'
import { mkdtempSync, rmSync, renameSync, readFileSync } from 'node:fs'
import { peerCall, peerRequest } from '../src/peer/client'
import { initPeer, startPeer, type PeerConfig } from '../src/peer/server'
import { endpoint } from '../src/peer/address'
import { type Key, type Operation, type RecordData } from '../src/team/protocol'
const host = 'https://desk.example',
  scope = 'support',
  token = 'a'.repeat(43),
  backup = 'b'.repeat(43)
const key = { host, department: scope, id: 't'.repeat(43), revision: 'r'.repeat(43) }
const envelope = 'b3.1.opaque.encrypted.signature'
const save = (key: Key, body = envelope): Operation => ({ op: 'save', key, body, version: 0 })
const read = (key: Key): Operation => ({ op: 'read', keys: [key] })
const fixture = (t: TestContext) => {
  const dir = mkdtempSync(join(tmpdir(), 'b3-peer-'))
  const cert = join(dir, 'cert.pem'),
    key = join(dir, 'key.pem')
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-subj',
      '/CN=test peer',
      '-days',
      '1',
      '-keyout',
      key,
      '-out',
      cert,
    ],
    { stdio: 'ignore' },
  )
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return {
    cert,
    key,
    port: 0,
    db: join(dir, 'peer.sqlite'),
    grants: [
      { token, agent: 'agent', host, scope },
      { token: backup, agent: 'mirror', host, scope, packagesOnly: true },
    ],
  } satisfies PeerConfig
}
test('pinned LAN coordinator enforces ACL, opaque record format and single claim across restarts', async (t) => {
  const config = fixture(t)
  const pin = initPeer(config)
  assert.throws(() => initPeer(config))
  let peer = await startPeer(config)
  try {
    const call = (op: Operation, credential = token) => peerCall(peer.url, pin, credential, op)
    await assert.rejects(peerCall(peer.url, 'f'.repeat(64), token, read(key)), /pin/)
    await assert.rejects(call(read(key), 'x'.repeat(43)), /denied/)
    await assert.rejects(call(read(key), backup), /denied/)
    await assert.rejects(call(read({ ...key, department: 'other' })), /denied/)
    await assert.rejects(call(read({ ...key, host: 'other' })), /denied/)
    await assert.rejects(call(save(key, 'plaintext')), /unsealed/)
    await assert.rejects(
      peerRequest(peer.url, pin, token, '/v1/drafts', save(key, 'plaintext')),
      /rejected/,
    )
    await assert.rejects(call(save({ ...key, id: 'raw-ticket' })), /rejected/)
    const saved = (await call(save(key))) as RecordData
    assert.equal(saved.body, envelope)
    const claim: Operation = { op: 'claim', key, version: saved.version }
    const results = await Promise.allSettled([call(claim), call(claim)])
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
    await peer.close()
    await assert.rejects(call(claim))
    peer = await startPeer(config)
    await assert.rejects(call(claim), /claimed/)
    const [held] = (await call(read(key))) as RecordData[]
    assert.equal(held.state, 'sending')
    assert.equal(held.body, '')
    assert(!('claim' in held))
  } finally {
    await peer.close()
  }
  renameSync(config.db, config.db + '.old')
  await assert.rejects(startPeer(config))
})
test('replica accepts only immutable encrypted packages and never becomes claim coordinator', async (t) => {
  const c = fixture(t)
  initPeer(c)
  const primary = await startPeer(c)
  try {
    const k = { ...key, id: 'k.' + key.id }
    const call = (op: Operation) => peerCall(primary.url, primary.pin, token, op)
    await call(save(key))
    await call(save(k))
    await assert.rejects(call(save(k, 'b3.1.some.other.value')), /changed/)
    await assert.rejects(
      peerRequest(primary.url, primary.pin, token, '/v1/packages', { host, scope, after: 0 }),
      /denied/,
    )
    const replicaConfig = {
      ...fixture(t),
      role: 'replica' as const,
      sources: [{ url: primary.url, pin: primary.pin, token: backup, host, scope }],
    }
    initPeer(replicaConfig)
    const replica = await startPeer(replicaConfig)
    try {
      await replica.replicateNow()
      await replica.replicateNow()
      const fetch = (op: Operation) => peerCall(replica.url, replica.pin, token, op)
      assert.deepEqual(await fetch(read(k)), await call(read(k)))
      await assert.rejects(fetch(read(key)), /denied/)
      await assert.rejects(fetch(save(k)), /denied/)
      await assert.rejects(fetch({ op: 'claim', version: 1, key }), /denied/)
    } finally {
      await replica.close()
    }
    const db = new DatabaseSync(replicaConfig.db, { readOnly: true })
    assert.equal(db.prepare('select count(*) n from packages').get()?.n, 1)
    assert.equal(db.prepare("select name from sqlite_master where name='drafts'").get(), undefined)
    db.close()
    await assert.rejects(startPeer({ ...replicaConfig, role: 'coordinator', sources: [] }), /identity/)
  } finally {
    await primary.close()
  }
})
test('explicit private peer origins only', () => {
  for (const bad of [
    'http://10.0.0.1',
    'https://example.com',
    'https://1.1.1.1',
    'https://10.0.0.1/path',
    'https://x@10.0.0.1',
    'https://0.0.0.0',
    'https://127.1',
  ])
    assert.throws(() => endpoint(bad))
  for (const ip of ['127.0.0.1', '10.20.30.40', '192.168.1.5', '172.31.0.1', '100.100.100.100'])
    assert.equal(endpoint('https://' + ip + ':7360').hostname, ip)
})

test('an unpinned TLS listener receives no bearer token or payload', async (t) => {
  const c = fixture(t)
  let bytes = 0
  const server = createServer({ key: readFileSync(c.key), cert: readFileSync(c.cert) }, (socket) => {
    socket.on('data', (chunk) => {
      bytes += chunk.length
    })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Missing port.')
    await assert.rejects(
      peerCall('https://127.0.0.1:' + address.port, 'f'.repeat(64), token, save(key)),
      /pin/,
    )
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  assert.equal(bytes, 0)
})

test('peer chat is opt-in and separate from replication credentials and draft storage', async (t) => {
  const config = fixture(t)
  const pin = initPeer(config)
  let peer = await startPeer(config)
  const poll = { op: 'poll', host, department: scope, after: 0 }
  const read = () => peerRequest(peer.url, pin, token, '/v1/chat', poll)
  try {
    await assert.rejects(read())
    await peer.close()
    peer = await startPeer({ ...config, chat: true })
    await assert.rejects(peerRequest(peer.url, pin, backup, '/v1/chat', poll))
    await peerRequest(peer.url, pin, token, '/v1/chat', {
      host,
      department: scope,
      op: 'publish',
      id: crypto.randomUUID(),
      kind: 'signal',
      cipher: envelope,
      ttl: 60,
    })
    assert.equal(((await read()) as { items: unknown[] }).items.length, 1)
    await peer.close()
    peer = await startPeer({ ...config, chat: true })
    assert.equal(((await read()) as { items: unknown[] }).items.length, 0)
  } finally {
    await peer.close()
  }
})
