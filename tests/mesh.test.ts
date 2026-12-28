import test, { type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { meshCall, meshStatus, startMesh, startMeshFromEnv, type MeshConfig } from '../src/mesh'
import type { Key, RecordData } from '../src/team/protocol'
import { peerRequest } from '../src/peer/client'

const group = { url: 'https://support.mesh.invalid', host: 'https://desk.example', scope: 'group1' }
const key = { host: group.host, department: group.scope, id: 't'.repeat(43), revision: 'r'.repeat(43) }
const info = { ...key, id: 'k.c.' + key.id }
const save = (text: string, version = 0, k = key) => ({
  op: 'save' as const,
  key: k,
  body: 'b3.1.' + text + '.sealed.signature',
  version,
})
const read = (k: Key = key) => ({ op: 'read' as const, keys: [k] })
type Device = Awaited<ReturnType<typeof startMesh>>
type View = RecordData & { alternatives?: RecordData[] }
const get = (d: Device, k = key) => (d.call('local', read(k)) as View[])[0]
const put = (d: Device, text: string, version = 0, k = key) =>
  d.call('local', save(text, version, k)) as View
async function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'b3mesh-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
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
  const config: MeshConfig = { ...group, cert, key, port: 0, db: join(dir, 'mesh.sqlite'), peers: [] }
  const node = await startMesh(config)
  config.port = Number(new URL(node.endpoint).port)
  await node.close()
  return {
    config,
    link: (a: string, b: string) => ({
      url: node.endpoint,
      pin: node.pin,
      token: a.repeat(43),
      acceptToken: b.repeat(43),
    }),
  }
}

test('disconnected writes converge through a third device and require explicit conflict resolution', async (t) => {
  const [a, b, c] = await Promise.all([fixture(t), fixture(t), fixture(t)])
  a.config.peers = [b.link('a', 'b')]
  b.config.peers = [a.link('b', 'a'), c.link('c', 'd')]
  c.config.peers = [b.link('d', 'c')]
  const A = await startMesh(a.config)
  try {
    await A.sync()
    assert.match(A.status(), /^0\/1/)
    const original = put(A, 'first')
    put(A, 'help', 0, info)
    assert.throws(() => put(A, 'replace', 0, info), /changed/)
    assert.throws(() => A.call('local', { op: 'claim', key, version: original.version }), /draft-only/)
    assert.throws(() => A.call('local', { ...save('test'), body: 'raw data' }), /sealed/)
    assert.throws(() => A.call('local', read({ ...key, department: 'different' })), /scope/)
    const C = await startMesh(c.config)
    try {
      put(C, 'offline')
      const B = await startMesh(b.config)
      try {
        await B.sync()
        assert.match(B.status(), /^2\/2/)
        await assert.rejects(
          peerRequest(B.endpoint, B.pin, 'x'.repeat(43), '/v1/packages', {}),
          /denied/,
        )
        await Promise.all([A.sync(), C.sync()])
        const conflict = get(A)
        assert.deepEqual(conflict, get(B))
        assert.deepEqual(conflict, get(C))
        assert.deepEqual(get(C, info), get(A, info))
        assert.equal(conflict.alternatives?.length, 1)
        assert.notEqual(conflict.version, original.version)
        assert.throws(() => put(A, 'stale', original.version), /changed/)
        const merged = put(A, 'merged', conflict.version)
        await B.sync()
        await C.sync()
        assert.deepEqual(get(C), merged)
        assert.equal(get(B).alternatives, undefined)
      } finally {
        await B.close()
      }
      const again = await startMesh(b.config)
      try {
        assert.deepEqual(get(again), get(A))
        C.call('device', { op: 'invalidate', key })
        await again.sync()
        await A.sync()
        assert.equal(get(A).state, 'superseded')
        assert.throws(() => put(A, 'resurrect', get(A).version), /changed/)
      } finally {
        await again.close()
      }
    } finally {
      await C.close()
    }
  } finally {
    await A.close()
  }
})

test('env singleton requires exact mesh and persists across restart', async (t) => {
  const { config } = await fixture(t)
  const path = config.db + '.json'
  writeFileSync(path, JSON.stringify(config))
  const previous = process.env.B3_MESH_CONFIG
  process.env.B3_MESH_CONFIG = path
  try {
    const processNode = await startMeshFromEnv()
    try {
      assert.match(meshStatus(group.url), /Drafts only/)
      await assert.rejects(
        meshCall('https://different.mesh.invalid', 'local', read()),
        /configured mesh/,
      )
      await meshCall(group.url, 'local', save('persist'))
    } finally {
      await processNode?.close()
    }
    await assert.rejects(meshCall(group.url, 'local', read()), /configured mesh/)
    const again = await startMeshFromEnv()
    try {
      const rows = (await meshCall(group.url, 'local', read())) as RecordData[]
      assert.equal(rows[0].body, save('persist').body)
    } finally {
      await again?.close()
    }
  } finally {
    if (previous === undefined) delete process.env.B3_MESH_CONFIG
    else process.env.B3_MESH_CONFIG = previous
  }
})

import { DatabaseSync } from 'node:sqlite'
import { Trust } from '../src/team/trust'
import { createAdmin, issuePolicy } from '../src/security'
import { Service, type Dependencies } from '../src/core/service'
test('managed mesh accepts local edits offline and blocks every helpdesk action', async (t) => {
  const { config } = await fixture(t)
  const path = config.db + '.json'
  writeFileSync(path, JSON.stringify(config))
  const previous = process.env.B3_MESH_CONFIG
  process.env.B3_MESH_CONFIG = path
  const mesh = await startMeshFromEnv()
  try {
    const security = {
      encrypt: (s: string) => Buffer.from(s).toString('base64'),
      decrypt: (s: string) => Buffer.from(s, 'base64').toString(),
    }
    const trust = new Trust(new DatabaseSync(':memory:'), security)
    const admin = createAdmin('Acme')
    const { host, scope: department, url } = group
    await trust.install(
      admin.signingKey,
      await issuePolicy(admin, {
        members: [
          { device: trust.keys.device, departments: [JSON.stringify(['liveagent', host, department])] },
        ],
        providers: ['codex'],
        modes: ['mesh'],
        endpoints: [{ mode: 'mesh', url }],
        requireTeam: true,
        allowExport: true,
      }),
    )
    let sent = 0
    const deps: Dependencies = {
      ...security,
      trust,
      connect: () => ({
        testConnection: async () => {},
        list: async () => [
          {
            id: 'id',
            source: 'liveagent',
            subject: 'Returns',
            department,
            revision: 'r1',
            updatedAt: '',
            customer: 'Customer',
            messages: [],
          },
        ],
        act: async () => {
          sent++
        },
      }),
      async generate() {
        return { body: 'Private answer', group: 'example', reason: 'local', needsInput: true }
      },
    }
    const service = new Service(new DatabaseSync(':memory:'), deps)
    service.configure(
      {
        ...service.settings,
        provider: 'codex',
        host,
        key: 'fake',
        mode: 'liveagent',
        liveWrites: true,
        mcpUrl: host + '/mcp',
        mcpToken: 'mock',
      },
      true,
    )
    await service.setTeam(url, department, '', { mode: 'mesh' })
    await service.sync()
    for (let i = 0; service.busy && i < 100; i++) await new Promise((r) => setTimeout(r, 20))
    const [draft] = (await service.snapshot()).items
    assert.ok(draft.team)
    await service.edit(draft.id, draft.version, 'Revised answer')
    const [updated] = (await service.snapshot()).items
    assert.equal(updated.draft?.body, 'Revised answer')
    for (const action of ['send', 'resolve'] as const)
      await assert.rejects(service.act([{ id: 'id', version: updated.version, action }]), /Direct peers/)
    assert.equal(sent, 0)
  } finally {
    await mesh?.close()
    if (previous === undefined) delete process.env.B3_MESH_CONFIG
    else process.env.B3_MESH_CONFIG = previous
  }
})

test('chat traverses pinned mesh links using pull only and never reaches the draft log', async (t) => {
  const [a, b] = await Promise.all([fixture(t), fixture(t)])
  a.config.peers = [b.link('a', 'b')]
  b.config.peers = [a.link('b', 'a')]
  const A = await startMesh({ ...a.config, chat: true })
  try {
    const B = await startMesh({ ...b.config, chat: true })
    try {
      const topic = { host: group.host, department: group.scope }
      const message = {
        ...topic,
        op: 'publish' as const,
        kind: 'message' as const,
        id: crypto.randomUUID(),
        cipher: 'b3.1.header.data.signature',
        ttl: 120,
      }
      await A.chat(message)
      const poll = { ...topic, op: 'poll' as const, after: 0 }
      const result = await B.chat(poll)
      assert(result.items)
      assert.equal(result.items[0].cipher, message.cipher)
      await assert.rejects(peerRequest(A.endpoint, A.pin, 'b'.repeat(43), '/v1/chat', message))
      await assert.rejects(A.chat({ ...poll, department: 'different' }))
      assert.equal(get(A), undefined)
    } finally {
      await B.close()
    }
  } finally {
    await A.close()
  }
})
