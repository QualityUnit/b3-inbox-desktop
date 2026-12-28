import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { Service } from '../src/core/service'
import { createAdmin, issuePolicy } from '../src/security'
import { Trust } from '../src/team/trust'
import { Channel } from '../src/team/channel'
import { Team } from '../src/team/client'
import { operation, type ChannelOperation, type RecordData } from '../src/team/protocol'
import type { Item } from '../src/types'

test('hosted review binds approval to the displayed version and does not send', async (t) => {
  const security = { encrypt: (s: string) => s, decrypt: (s: string) => s }
  const host = 'https://desk.example',
    department = 'Support',
    url = 'https://reviews.example'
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
  const db = new DatabaseSync(':memory:'),
    other = new DatabaseSync(':memory:')
  t.after(() => {
    db.close()
    other.close()
  })
  const reviewer = new Trust(db, security),
    writer = new Trust(other, security)
  const admin = createAdmin('test')
  const policy = await issuePolicy(admin, {
    modes: ['cloud'],
    providers: ['codex'],
    requireTeam: true,
    endpoints: [{ mode: 'cloud', url }],
    members: [writer, reviewer].map((trust) => ({
      device: trust.keys.device,
      departments: [JSON.stringify([ticket.source, host, department])],
    })),
  })
  for (const trust of [reviewer, writer]) await trust.install(admin.signingKey, policy)
  const options = { mode: 'cloud' as const }
  const team = new Team(
    url,
    'author',
    host,
    department,
    new Channel(writer, options, 'liveagent', url, host, department),
  )
  let row: RecordData & { approvedBy?: string }
  let permitted = true,
    required = true,
    approvals = 0,
    claims = 0,
    sends = 0
  t.mock.method(globalThis, 'fetch', async (address: string, init: RequestInit) => {
    assert.equal(address, url + '/v1/drafts')
    const op: ChannelOperation = JSON.parse(String(init.body))
    assert.doesNotMatch(String(init.body), /private-id|private-revision|customer response/)
    const author =
      new Headers(init.headers).get('Authorization') === 'Bearer author' ? 'Writer' : 'Reviewer'
    const view = () => ({
      ...row,
      reviewRequired: required,
      canApprove: permitted && required && author !== row.author && !row.approvedBy,
    })
    switch (op.op) {
      case 'save':
        row = {
          id: op.key.id,
          revision: op.key.revision,
          author,
          version: op.version + 1,
          updated: Date.now(),
          state: 'draft',
          body: op.body,
        }
        return Response.json(view())
      case 'read':
        return Response.json(op.keys.some((k) => k.id === row.id) ? [view()] : [])
      case 'approve':
        approvals++
        assert.equal(view().canApprove, true)
        assert.deepEqual(Object.keys(op).sort(), ['key', 'op', 'version'])
        assert.equal(op.key.id, row.id)
        assert.equal(op.version, row.version)
        row = { ...row, approvedBy: author, version: row.version + 1 }
        return Response.json(view())
      case 'claim':
        claims++
        return Response.json({ ...row, state: 'sending', claim: randomUUID() })
      case 'sent':
        return Response.json({ ...row, state: 'sent' })
      default:
        throw Error('Unexpected operation')
    }
  })
  await team.save(ticket, 'customer response')
  const original = { ...row! }
  await team.save(ticket, 'another customer response')
  const alternate = { ...row! }
  row = original
  const service = new Service(db, {
    ...security,
    trust: reviewer,
    connect: () => ({
      testConnection: async () => {},
      list: async () => [ticket],
      act: async () => {
        sends++
      },
    }),
    async generate() {
      throw Error('Unexpected generation')
    },
  })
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
      autoDraft: false,
    },
    true,
  )
  await service.setTeam(url, department, 'r'.repeat(43), options)
  await service.sync()
  const current = async () => (await service.snapshot()).items[0]
  const act = async (action: 'send' | 'resolve') =>
    service.act([{ id: ticket.id, version: (await current()).version, action }], undefined, () => true)
  const first = await current()
  assert.equal(first.team?.canApprove, true)
  for (const action of ['send', 'resolve'] as const) await assert.rejects(act(action), /approval/)
  const approve = async () => service.approveDraft(ticket.id, (await current()).version)
  row = alternate
  await assert.rejects(approve(), /changed/)
  row = { ...original, version: 2 }
  await assert.rejects(approve(), /changed/)
  row = original
  permitted = false
  await assert.rejects(approve(), /changed/)
  await service.sync()
  assert.equal((await current()).team?.canApprove, false)
  await assert.rejects(approve(), /cannot be approved/)
  required = false
  await service.sync()
  assert.equal((await current()).team?.reviewRequired, false)
  required = permitted = true
  await service.sync()
  await assert.rejects(service.approveDraft(ticket.id, first.version), /changed/)
  assert.equal(approvals, 0)
  await approve()
  assert.equal(approvals, 1)
  assert.equal(claims, 0)
  assert.equal(sends, 0)
  const approved = await current()
  assert.equal(approved.team?.approvedBy, 'Reviewer')
  assert.equal(approved.team?.author, 'Writer')
  assert.equal(approved.draft?.body, 'customer response')
  await service.edit(ticket.id, approved.version, 'edited customer response')
  assert.equal((await current()).team?.approvedBy, undefined)
  await assert.rejects(approve(), /cannot be approved/)
  await assert.rejects(act('resolve'), /approval/)
  row = { ...row, version: row.version + 1, approvedBy: 'Writer' }
  await service.sync()
  row.approvedBy = undefined
  await assert.rejects(act('send'), /approval/)
  assert.equal(claims, 0)
  row.approvedBy = 'Writer'
  const reviewed = [{ id: ticket.id, version: (await current()).version, action: 'send' as const }]
  await assert.rejects(service.act(reviewed), /cancelled/)
  await assert.rejects(
    service.act(reviewed, undefined, () => false),
    /cancelled/,
  )
  assert.equal(claims, 0)
  assert.equal(sends, 0)
  await act('send')
  assert.equal(claims, 1)
  assert.equal(sends, 1)
  const local = new Team(url, 'test', host, department)
  await assert.rejects(local.approve(first), /cannot be approved/)
  assert.equal(operation.safeParse({ op: 'approve', key: team.key(ticket), version: 1 }).success, false)
})
