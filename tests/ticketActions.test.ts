import { ranked } from '../src/ui/actionUsage'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Gateway } from '../src/connectors/mcp'
import { command } from '../src/connectors/operations'
import { Service } from '../src/core/service'
import { available, type Operation } from '../src/core/ticketActions'
import type { Item } from '../src/types'
const ticket: Item = {
  id: 'case',
  subject: 'Question',
  customer: 'person',
  source: 'liveagent',
  revision: 'one',
  updatedAt: '2026-01-01',
  messages: [],
  department: 'Billing',
  status: 'queued',
  version: 1,
  chat: [],
  evidence: [],
}
test('postponement uses UTC seconds, rejects invalid dates and never includes a reply', () => {
  const until = new Date(Date.now() + 3600000).toISOString()
  assert.deepEqual(command('case', { kind: 'postpone', until, value: 'Waiting' }), {
    name: 'postpone_ticket',
    arguments: { ticketId: 'case', postponeUntil: until.slice(0, 19) + 'Z', note: 'Waiting' },
  })
  for (const until of ['invalid', '2000-01-01', '2099-01-01'])
    assert.throws(() => command('case', { kind: 'postpone', until }))
  assert.throws(() => command('case', { kind: 'send' } as never))
  assert.throws(() => command('case', { kind: 'field', code: 'x', value: 'x', format: 'ticketId' }))
  assert.deepEqual(command('case', { kind: 'unassign' }).arguments, { ticketId: 'case', agentId: null })
  assert.deepEqual(command('case', { kind: 'addTags', value: 'a, b' }).arguments, {
    ticketId: 'case',
    tags: ['a', 'b'],
  })
  assert.deepEqual(command('case', { kind: 'resolve' }).arguments, { ticketId: 'case', silent: true })
  assert.equal(command('case', { kind: 'answered' }).name, 'mark_ticket_answered')
  assert.equal(command('case', { kind: 'spam' }).name, 'mark_as_spam')
})
test('LiveAgent advertises only available ticket operations and rejects missing tools', async () => {
  const writes: unknown[] = []
  const gateway = new Gateway({
    listTools: async (args?: { cursor: string }) => ({
      tools: [
        {
          name: args ? 'mark_as_spam' : 'mark_ticket_answered',
          inputSchema: { properties: { ticketId: { type: 'string' } } },
        },
      ],
      nextCursor: args ? undefined : 'page2',
    }),
    callTool: async (params: unknown) => {
      writes.push(params)
      return {}
    },
  } as never)
  assert.deepEqual(await gateway.supported(available(ticket)), ['answered', 'spam'])
  await assert.rejects(gateway.manage('case', { kind: 'delete' }))
  await gateway.manage('case', { kind: 'answered' })
  assert.deepEqual(writes, [{ name: 'mark_ticket_answered', arguments: { ticketId: 'case' } }])
})
test('provider and completed-state actions do not cross boundaries', () => {
  assert.deepEqual(available({ ...ticket, status: 'resolved', outcome: { kind: 'spam' } }), ['notSpam'])
  assert.deepEqual(available({ ...ticket, status: 'resolved' }), ['reopen'])
  assert.deepEqual(available({ ...ticket, status: 'uncertain' }), [])
  assert.deepEqual(available({ ...ticket, source: 'jira' }), ['resolve', 'note'])
  assert.ok(!available({ ...ticket, source: 'gmail' }).includes('answered'))
})
for (const kind of ['answered', 'spam', 'resolve', 'postpone'] as const)
  test(kind + ' before drafting requires confirmation, checks version and blocks replay', async (t) => {
    const db = new DatabaseSync(':memory:')
    t.after(() => db.close())
    const writes: string[] = []
    const service = new Service(db, {
      encrypt: (v) => v,
      decrypt: (v) => v,
      connect: () => ({
        async testConnection() {},
        async list() {
          return [ticket]
        },
        async act(_, action, body) {
          assert.equal(body, '')
          writes.push(action)
        },
        async manage(_, op) {
          writes.push(op.kind)
        },
      }),
      async generate() {
        throw Error('No AI expected')
      },
    })
    service.configure(
      {
        ...service.settings,
        provider: 'codex',
        mode: 'liveagent',
        host: 'https://test.example',
        key: 'test',
        mcpToken: 'mock',
        mcpUrl: 'https://test.example/mcp',
        target: 0,
        liveWrites: true,
      },
      true,
    )
    await service.sync()
    const item = (await service.snapshot()).items[0]
    const op: Operation = {
      kind,
      ...(kind === 'postpone' ? { until: new Date(Date.now() + 3600000).toISOString() } : {}),
    }
    const apply = (yes = true) => service.manageTicket(item.id, item.version, op, undefined, () => yes)
    await assert.rejects(apply(false), /cancelled/)
    await assert.rejects(
      service.manageTicket(item.id, item.version, { kind: 'send' }, undefined, () => true),
    )
    assert.deepEqual(writes, [])
    assert.deepEqual((await service.snapshot()).actionUsage, {})
    await apply()
    assert.deepEqual((await service.snapshot()).actionUsage, { [kind]: 1 })
    assert.equal((await service.snapshot()).items[0].outcome?.kind, kind)
    await assert.rejects(apply())
    assert.deepEqual(writes, [kind])
  })

test('shortcuts rank completed actions with stable ties and respect provider availability', () => {
  const actions = available(ticket)
  const order = ranked({ spam: 9, answered: 3, resolve: 3, close: 20 }, actions)
  assert.deepEqual(order.slice(0, 4), ['spam', 'resolve', 'answered', 'postpone'])
  assert.equal(order.includes('close'), false)
  assert.equal(actions[0], 'postpone')
})
