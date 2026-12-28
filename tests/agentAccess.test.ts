import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Service, type Dependencies } from '../src/core/service'
import { AccessDenied } from '../src/connectors/access'
import { LiveAgent } from '../src/connectors/live'
import { groupBubbles, bubbles } from '../src/knowledge/plot'
import type { Ticket } from '../src/types'
const answer = { body: 'Please confirm.', reason: 'Clarify', needsInput: true, group: 'test' }
const ticket: Ticket = {
  id: 'private-id',
  subject: 'Question',
  customer: 'private-contact',
  department: 'Customer support',
  messages: [{ role: 'customer', text: 'Question' }],
  updatedAt: '2026-01-02',
  revision: 'one',
  source: 'liveagent',
}
function fixture() {
  const db = new DatabaseSync(':memory:')
  let denied = false,
    calls = 0
  const deps: Dependencies = {
    encrypt: (v) => v,
    decrypt: (v) => v,
    connect: () => ({
      async list() {
        if (denied) throw new AccessDenied(403)
        return [ticket]
      },
      async testConnection() {},
      async act() {
        throw Error('unexpected write')
      },
    }),
    async generate() {
      throw Error('unexpected fallback')
    },
    async generateClaude(name, t, e, c, d, onTokens) {
      assert.equal(name, 'claude')
      calls++
      onTokens?.(50)
      return answer
    },
  }
  const service = new Service(db, deps)
  service.configure(
    {
      ...service.settings,
      provider: 'claude',
      host: 'https://example.test',
      mode: 'liveagent',
      liveWrites: true,
      key: 'test',
      mcpUrl: 'https://example.test/api/mcp',
      mcpToken: 'mock',
    },
    true,
  )
  return { service, db, deps, deny: (flag: boolean) => (denied = flag), calls: () => calls }
}
test('agent activity stays separate and denied tickets remain hidden across restart until relisted', async (t) => {
  const f = fixture()
  t.after(() => f.db.close())
  await f.service.sync()
  await new Promise((resolve) => setImmediate(resolve))
  const first = await f.service.snapshot()
  assert.deepEqual(first.activity, { drafts: 1, revisions: 0, tokens: 50, measured: 1 })
  f.deny(true)
  await assert.rejects(f.service.sync(), /403/)
  assert.equal(f.service.settings.liveWrites, false)
  assert.equal(f.service.phoneItems().length, 0)
  const next = new Service(f.db, f.deps)
  assert.equal((await next.snapshot()).items.length, 0)
  f.deny(false)
  await next.sync()
  assert.equal((await next.snapshot()).items[0].draft?.body, answer.body)
  assert.equal(f.calls(), 1)
  next.configure({ ...next.settings, provider: 'codex' }, true)
  assert.equal((await next.snapshot()).activity.tokens, 0)
})
test('LiveAgent communicates explicit access denial separately from network failures', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 401 }))
  await assert.rejects(new LiveAgent('https://example.test', 'test').list(''), AccessDenied)
})
test('archive bubbles preserve sizes without creating one record per ticket', () => {
  const groups = [
    { label: 'billing', n: 10, x: 250, y: 180 },
    { label: 'access', n: 5, x: 251, y: 185 },
  ]
  const expanded = groups.flatMap((g) =>
    Array.from({ length: g.n }, (_, i) => ({ ...g, id: String(i) })),
  )
  assert.deepEqual(groupBubbles(groups, 10), bubbles(expanded, 10))
})
test('unsupported saved agents pause work and cannot fall back to another agent', async (t) => {
  const f = fixture()
  t.after(() => f.db.close())
  const invalid = { ...f.service.settings, provider: 'retired-agent' as never }
  assert.throws(() => f.service.configure(invalid))
  f.db.prepare('update config set data=? where id=1').run(JSON.stringify(invalid))
  const restored = new Service(f.db, f.deps)
  assert.equal(restored.settings.target, 0)
  assert.equal(restored.settings.liveWrites, false)
  assert.throws(() => restored.configure({ ...restored.settings, target: 5 }))
  await restored.sync()
  assert.equal(f.calls(), 0)
  assert.equal((await restored.snapshot()).autoDraftsToday, 0)
})

test('browsing hundreds of summaries loads only the selected history and never drafts from headers', async (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  let loaded = 0,
    generated = 0
  const rows = Array.from({ length: 633 }, (_, i) => ({
    ...ticket,
    id: 'row' + i,
    summaryOnly: true,
    messages: [],
    revision: 'summary',
  }))
  const service = new Service(db, {
    encrypt: (v) => v,
    decrypt: (v) => v,
    connect: () => ({
      async testConnection() {},
      async list(_, cache, limit) {
        assert.equal(limit, 10000)
        return rows.map((r) => cache?.get(r.id) ?? r)
      },
      async loadConversation(id) {
        loaded++
        return { ...ticket, id, revision: 'full' }
      },
      async act() {
        throw Error('unexpected write')
      },
    }),
    async generate(_, row) {
      assert.equal(row.messages[0].text, 'Question')
      assert.ok(!row.summaryOnly)
      generated++
      return answer
    },
  })
  service.configure(
    {
      ...service.settings,
      mode: 'liveagent',
      provider: 'codex',
      host: 'https://example.test',
      key: 'test',
      target: 0,
    },
    true,
  )
  await service.sync()
  const snap = await service.snapshot()
  assert.equal(snap.items.length, 633)
  assert.equal(loaded, 0)
  const last = snap.items.at(-1)!
  const full = await service.readConversation(last.id, last.version)
  assert.equal(full.messages[0].text, 'Question')
  assert.equal(loaded, 1)
  assert.equal(generated, 0)
  await service.sync()
  assert.equal(service.conversation(full.id, full.version).revision, 'full')
  service.configure({ ...service.settings, target: 2 })
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(generated, 2)
  assert.equal(loaded, 3)
  assert.equal((await service.snapshot()).autoDraftsToday, 2)
})
