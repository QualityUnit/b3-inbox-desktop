import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { initPeer, startPeer } from '../src/peer/server'
import { createAdmin, issuePolicy } from '../src/security'
import { Trust } from '../src/team/trust'
import { Channel } from '../src/team/channel'
import { Team } from '../src/team/client'
import { Service, type Dependencies } from '../src/core/service'
import type { Item } from '../src/types'
const security = {
  encrypt: (s: string) => Buffer.from(s).toString('base64'),
  decrypt: (s: string) => Buffer.from(s, 'base64').toString(),
}
const host = 'https://desk.example',
  department = 'support'
const ticket: Item = {
  id: 'private-id',
  revision: 'private-revision',
  department,
  source: 'liveagent',
  subject: 'private',
  updatedAt: '',
  customer: 'person',
  messages: [],
  evidence: [],
  chat: [],
  version: 1,
  status: 'queued',
}
test('two approved desktops share ciphertext, gate retrieval, and fail closed on partitions and revocation', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'b3-end-to-end-'))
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
  const token = 'a'.repeat(43),
    second = 'b'.repeat(43)
  const config = {
    cert,
    key,
    port: 0,
    db: join(dir, 'server.sqlite'),
    grants: [token, second]
      .map((token, i) => ({ agent: 'user' + i, host, scope: department, token }))
      .concat([{ agent: 'sales', host: 'other', scope: 'sales', token: 'c'.repeat(43) }]),
  }
  const pin = initPeer(config)
  const peer = await startPeer(config)
  let closed = false
  t.after(async () => {
    if (!closed) await peer.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const store = new DatabaseSync(':memory:')
  const a = new Trust(store, security),
    b = new Trust(new DatabaseSync(':memory:'), security)
  const admin = createAdmin('test')
  const options = { mode: 'peer' as const, pin }
  const scope = JSON.stringify(['liveagent', host, department])
  const members = [a, b].map((v, i) => ({
    device: v.keys.device,
    departments: [scope],
    access: {
      user: 'agent' + i,
      company: i ? ('reader' as const) : ('publisher' as const),
      departments: [{ scope, role: i ? ('contributor' as const) : ('publisher' as const) }],
    },
  }))
  members[1].departments.push(JSON.stringify(['liveagent', 'other', 'sales']))
  const settings = {
    requireTeam: true,
    allowExport: true,
    endpoints: [{ ...options, url: peer.url }],
    modes: ['peer' as const],
    providers: ['codex' as const],
    members,
  }
  const policy = await issuePolicy(admin, settings)
  await a.install(admin.signingKey, policy)
  await b.install(admin.signingKey, policy)
  const restored = new Trust(store, security)
  await restored.reload()
  assert.equal(restored.status().epoch, 1)
  assert.doesNotMatch(JSON.stringify(restored.status()), /signingSecret|encryptionSecret/)
  assert.throws(() => b.authorize('cloud', peer.url))
  let sends = 0
  const deps: Dependencies = {
    ...security,
    trust: restored,
    connect: () => ({
      testConnection: async () => {},
      list: async () => [ticket],
      act: async () => {
        sends++
      },
    }),
    async generate() {
      return { body: 'customer response', group: 'demo', reason: 'local', needsInput: true }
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
  await service.sync()
  await new Promise((resolve) => setImmediate(resolve))
  const send = async () =>
    service.act(
      [{ id: ticket.id, version: (await service.snapshot()).items[0].version, action: 'send' }],
      undefined,
      () => true,
    )
  await assert.rejects(send(), /coordinator/)
  await service.setTeam(peer.url, department, token, options)
  const other = new Team(
    peer.url,
    second,
    host,
    department,
    new Channel(b, options, 'liveagent', peer.url, host, department),
  )
  assert.equal((await other.read([ticket]))[0].body, 'customer response')
  await assert.rejects(other.knowledge('returns', false, 'Unauthorized'), /Publisher/)
  await assert.rejects(other.knowledge('global', true, 'Unauthorized'), /Publisher/)
  const pending = 'review/' + a.keys.device.id + '/refunds-v2'
  await other.knowledge(pending, false, 'Review this refund policy')
  await assert.rejects(other.knowledge(pending, false), /assigned reviewer/)
  await assert.rejects(other.knowledge('refunds-v2', false), /No matching/)
  assert.equal(
    await service.guidance('refunds-v2', false, undefined, 'review'),
    'Review this refund policy',
  )
  await assert.rejects(service.guidance('refunds-v2', false, 'Different', 'approve'))
  await service.guidance('refunds-v2', false, 'Review this refund policy', 'approve')
  assert.equal(await other.knowledge('refunds-v2', false), 'Review this refund policy')
  await service.guidance('returns', false, 'Require approval', 'publish')
  assert.equal(await other.knowledge('returns', false), 'Require approval')
  await service.guidance('returns', false, 'Require approval', 'use')
  const latest = async (after: number) =>
    service.guidance('returns', false, undefined, 'latest:' + after)
  assert.deepEqual(JSON.parse(await latest(0)), { edition: 1, body: 'Require approval' })
  assert.equal(await latest(1), '')
  await assert.rejects(service.guidance('returns', false, 'Invalid', 'update:1', 'Wrong base'))
  const attempts = await Promise.allSettled(
    ['First change', 'Second change'].map((body) =>
      service.guidance('returns', false, body, 'update:1', 'Require approval'),
    ),
  )
  assert.equal(attempts.filter((x) => x.status === 'fulfilled').length, 1)
  const winner = JSON.parse(await latest(1))
  assert.equal(winner.edition, 2)
  assert.equal(await other.knowledge('editions/returns/2', false), winner.body)
  assert.equal(await other.knowledge('returns', false), 'Require approval')
  await service.guidance('returns', false, 'Combined changes', 'update:2', winner.body)
  assert.deepEqual(JSON.parse(await latest(0)), { edition: 3, body: 'Combined changes' })
  await service.guidance('returns', false, 'Combined changes', 'enable:3')
  assert.equal(await service.guidance('returns', false), 'Combined changes')
  await assert.rejects(service.guidance('returns', false, 'Require approval', 'enable:1'), /changed/)
  await assert.rejects(service.guidance('returns', false, 'Require approval', 'use'), /changed/)
  const sales = new Team(
    peer.url,
    'c'.repeat(43),
    'other',
    'sales',
    new Channel(b, options, 'liveagent', peer.url, 'other', 'sales'),
  )
  await sales.test()
  await assert.rejects(sales.knowledge('returns', false), /No matching/)
  await service.guidance('returns', true, 'Company rules', 'publish')
  assert.equal(await sales.knowledge('returns', true), 'Company rules')
  await assert.rejects(service.guidance('returns', true, 'Replacement', 'publish'))
  const db = new DatabaseSync(config.db)
  const stored = JSON.stringify([
    db.prepare('select * from drafts').all(),
    db.prepare('select * from packages').all(),
  ])
  assert.doesNotMatch(stored, /private-id|private-revision|customer response|Require approval|returns/)
  const raw = db.prepare('select body from drafts').get()!.body as string
  db.prepare('update drafts set body=?').run(raw.slice(0, -10) + 'rewrittenX')
  await assert.rejects(other.read([ticket]))
  await assert.rejects(send())
  db.prepare('update drafts set body=?').run(raw)
  db.close()
  const rotated = await issuePolicy(admin, { ...settings, members: members.slice(0, 1) }, policy)
  await b.install(admin.signingKey, rotated)
  await assert.rejects(other.read([ticket]), /revoked/)
  await assert.rejects(b.install(admin.signingKey, policy))
  await peer.close()
  closed = true
  await assert.rejects(send())
  assert.equal(sends, 0)
})
