import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Service, type Dependencies } from '../src/core/service'
import { Trust } from '../src/team/trust'
import { PhoneView, type PhoneAction } from '../src/mobile/view'
import { act } from '../src/mobile/actions'
import type { Item } from '../src/types'

async function setup(t: TestContext, liveWrites = true) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const sent: string[] = []
  const account = 'account'
  const deps: Dependencies = {
    encrypt: (s) => s,
    decrypt: (s) => s,
    connect: () => ({
      async testConnection() {},
      async list() {
        return ['A', 'B', 'C'].map((id) => ({
          source: 'liveagent' as const,
          id: 'private-' + id,
          subject: 'Question ' + id,
          customer: 'private-person',
          department: 'Support',
          revision: 'one',
          updatedAt: '',
          messages: [],
        }))
      },
      async act(ticket, action, body) {
        assert.equal(action, 'send')
        sent.push(ticket.id + ': ' + body)
        hooks.afterSend?.()
      },
    }),
    async generate(_path, _ticket, _evidence, chat, previous) {
      if (previous) await hooks.generating?.()
      return {
        body: previous ? 'Revised: ' + chat.at(-1)?.text : 'Draft',
        reason: '',
        needsInput: false,
        group: '',
      }
    },
  }
  const hooks: { generating?: () => Promise<void>; afterSend?: () => void } = {}
  const service = new Service(db, deps)
  const view = new PhoneView(new Trust(db, deps))
  service.configure(
    {
      ...service.settings,
      host: 'https://example.test',
      mode: 'liveagent',
      provider: 'codex',
      key: 'dummy',
      mcpUrl: 'https://example.test/mcp',
      mcpToken: 'mock',
      liveWrites,
    },
    true,
  )
  await service.sync()
  await new Promise((resolve) => setImmediate(resolve))
  const read = () => view.read(account, service.settings, service.phoneItems())
  const select = (actions: PhoneAction[] = [], count = 2) => {
    const items = service.phoneItems()
    view.select(account, service.settings, items, items.slice(0, count), actions)
    return read()!.items.map(({ id, version }) => ({ id, version }))
  }
  const action = (input: unknown) => act(view, account, service, input, () => !!read())
  return { service, view, read, select, action, sent, hooks }
}

test('phone editing follows only its own saves, rejects replay and cannot read other fields', async (t) => {
  const { service, select, read, action } = await setup(t)
  const old = select()
  assert.deepEqual(read()?.items[0].actions, [])
  assert.doesNotMatch(JSON.stringify(read()), /private-/)
  await assert.rejects(action({ op: 'edit', targets: [old[0]], text: 'denied' }))
  const [a, b] = select(['edit', 'chat'])
  assert.notEqual(a.id, old[0].id)
  for (const targets of [[old[0]], [a, b], [b, b], [{ ...a, version: a.version + 1 }]])
    await assert.rejects(action({ op: 'edit', targets, text: 'denied' }))
  await assert.rejects(action({ op: 'edit', targets: [a], text: ' ' }))
  await assert.rejects(action({ op: 'chat', targets: [a], text: 'x'.repeat(8001) }))
  await assert.rejects(action({ op: 'chat', targets: [a], text: 'prompt', other: 'rejected' }))
  await action({ op: 'edit', targets: [a], text: 'New reply' })
  const edited = read()!.items[0]
  assert.equal(edited.body, 'New reply')
  assert.notEqual(edited.version, a.version)
  await assert.rejects(action({ op: 'edit', targets: [a], text: 'replay' }))
  await service.edit('private-A', edited.version, 'New desktop reply')
  assert.deepEqual(
    read()!.items.map((t) => t.id),
    [b.id],
  )
  await action({ op: 'chat', targets: [b], text: 'Make shorter' })
  assert.equal(read()!.items[0].body, 'Revised: Make shorter')
  assert.equal(read()!.items[0].id, b.id)
})

test('AI revision stays paired during polling and cannot replace a revoked selection', async (t) => {
  const { service, view, select, read, action, hooks } = await setup(t)
  const targets = select(['chat'], 1)
  hooks.generating = async () => {
    assert.deepEqual(read()?.items, [])
    await assert.rejects(action({ op: 'chat', targets, text: 'second' }))
    view.reset()
    selectOther()
  }
  function selectOther() {
    const items = service.phoneItems()
    view.select('account', service.settings, items, [items[1]], ['chat'])
  }
  await assert.rejects(action({ op: 'chat', targets, text: 'revision' }))
  assert.equal(read()?.items[0].subject, 'Question B')
  assert.equal(service.phoneItems()[0].draft?.body, 'Draft')
})

test('send validates the whole selection and explicit confirmation before calling the desktop', async (t) => {
  const { sent, select, action, read, service } = await setup(t)
  const [a, b] = select(['send'])
  for (const input of [
    { op: 'send', targets: [a] },
    { op: 'send', targets: [a, b], confirmed: false },
    { op: 'resolve', targets: [a], confirmed: true },
    { op: 'send', targets: [a, a], confirmed: true },
    { op: 'send', targets: [a, { ...b, version: b.version + 1 }], confirmed: true },
    { op: 'send', targets: [a], confirmed: true, text: 'different reply' },
  ])
    await assert.rejects(action(input))
  assert.equal(sent.length, 0)
  await action({ op: 'send', targets: [a, b], confirmed: true })
  assert.deepEqual(sent, ['private-A: Draft', 'private-B: Draft'])
  assert.equal(read(), null)
  assert.notEqual(service.phoneItems()[2].status, 'sent')
  await assert.rejects(action({ op: 'send', targets: [a], confirmed: true }))
})

test('a session ending during a bulk send blocks subsequent operations', async (t) => {
  const { sent, view, select, action, hooks } = await setup(t)
  const targets = select(['send'])
  hooks.afterSend = () => view.reset()
  await assert.rejects(action({ op: 'send', targets, confirmed: true }), /Action stopped/)
  assert.deepEqual(sent, ['private-A: Draft'])
})

test('desktop write setting blocks mobile send and grants cannot bypass hosted review', async (t) => {
  const { sent, select, read, action } = await setup(t, false)
  const targets = select(['send', 'approve'])
  assert.deepEqual(read()?.items[0].actions, [])
  for (const op of ['send', 'approve']) await assert.rejects(action({ op, targets, confirmed: true }))
  assert.equal(sent.length, 0)
})

test('bulk approval is separate from sending and requires a reviewable saved version', async (t) => {
  const { service, select, read, action, sent } = await setup(t)
  const rows = service.phoneItems()
  const metadata = { reviewRequired: true, canApprove: true, version: 1, author: 'writer', updated: 1 }
  for (const row of rows) row.team = metadata
  const approved: string[] = []
  t.mock.method(
    service,
    'approveDraft',
    async (id: string, version: number, guard: { check(): void; saved(t: Item): void }) => {
      guard.check()
      const previous = rows.find((row) => row.id === id)!
      assert.equal(previous.version, version)
      const next = {
        ...previous,
        version: version + 10,
        team: { ...metadata, approvedBy: 'reviewer', canApprove: false },
      }
      approved.push(id)
      rows[rows.indexOf(previous)] = next
      guard.saved(next)
    },
  )
  t.mock.method(service, 'phoneItems', () => rows)
  const targets = select(['approve', 'send'])
  assert.deepEqual(read()?.items[0].actions, ['approve'])
  await assert.rejects(action({ op: 'send', targets, confirmed: true }))
  await assert.rejects(action({ op: 'approve', targets }))
  assert.deepEqual(approved, [])
  await action({ op: 'approve', targets, confirmed: true })
  assert.deepEqual(approved, ['private-A', 'private-B'])
  assert.deepEqual(read()?.items[0].actions, ['send'])
  await assert.rejects(action({ op: 'approve', targets, confirmed: true }))
  assert.deepEqual(sent, [])
})

test('native approval handshake can revise, review and send a single version through the service', async (t) => {
  const { Native } = await import('../src/mobile/native')
  const { select, read, view, service, sent } = await setup(t)
  select(['chat', 'edit', 'send'])
  const native = new Native(read, (input, valid) => act(view, 'account', service, input, valid))
  t.after(() => native.revoke())
  const qr = await native.pair('https://desktop.example')
  const { token } = JSON.parse(Buffer.from(qr.split('#')[1], 'base64url').toString())
  const pairing = await native.request('/pair', { token })
  assert.equal(pairing.status, 202)
  const { token: bearer, code } = pairing.data as { token: string; code: string }
  const run = (input: unknown) => native.request('/action', input, bearer)
  assert.equal((await run({})).status, 403)
  native.approve(code)
  async function draft() {
    const reply = await native.request('/drafts', undefined, bearer)
    assert.equal(reply.status, 200)
    assert.doesNotMatch(JSON.stringify(reply.data), /private-|account/)
    const { id, version, body } = (
      reply.data as { items: { id: string; version: number; body: string }[] }
    ).items[0]
    return { body, targets: [{ id, version }] }
  }
  const first = await draft()
  assert.equal((await run({ op: 'chat', targets: first.targets, text: 'Please simplify' })).status, 200)
  const second = await draft()
  assert.equal(second.body, 'Revised: Please simplify')
  assert.equal((await run({ op: 'edit', targets: second.targets, text: 'Ready to send' })).status, 200)
  const third = await draft()
  assert.equal(third.body, 'Ready to send')
  assert.equal((await run({ op: 'send', targets: second.targets, confirmed: true })).status, 409)
  assert.equal((await run({ op: 'send', targets: third.targets, confirmed: true })).status, 200)
  assert.equal((await run({ op: 'send', targets: third.targets, confirmed: true })).status, 409)
  assert.deepEqual(sent, ['private-A: Ready to send'])
})
