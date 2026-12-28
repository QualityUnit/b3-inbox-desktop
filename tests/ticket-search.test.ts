import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { setImmediate as tick } from 'node:timers/promises'
import { Accounts } from '../src/storage/accounts'
import { Service, type Dependencies } from '../src/core/service'
import type { Item, Ticket } from '../src/types'

const host = 'https://desk.example'
const ticket: Ticket = {
  id: 'ID-427',
  source: 'liveagent',
  department: 'Support',
  subject: 'Renewal',
  customer: 'Customer',
  updatedAt: '2026-03-01',
  revision: 'one',
  messages: [{ role: 'customer', text: 'Quote "a+b" OR x* and Zürich 🍇🦉🐝. before\0after' }],
}
const ready: Item = {
  ...ticket,
  version: 1,
  draft: { body: 'Original draft', group: 'Subscription', reason: '', needsInput: false },
  chat: [],
  evidence: [],
  status: 'ready',
}
function deps(list: () => Promise<Ticket[]>): Dependencies {
  return {
    encrypt: (v) => Buffer.from(v).toString('base64'),
    decrypt: (v) => Buffer.from(v, 'base64').toString(),
    connect: () => ({
      async testConnection() {},
      list,
      async act() {
        throw Error('No helpdesk actions')
      },
    }),
    async generate() {
      throw Error('No AI calls')
    },
  }
}
function setup(db: DatabaseSync, options: Dependencies, department = '') {
  const first = new Service(db, options)
  first.configure(
    {
      ...first.settings,
      host,
      key: 'fixture',
      mode: 'liveagent',
      provider: 'codex',
      autoDraft: false,
      department,
    },
    true,
  )
}
async function indexed(db: DatabaseSync, n: number) {
  const count = db.prepare('select count(*) as n from ticketDocuments')
  for (let i = 0; i < 100 && count.get()?.n !== n; i++) await tick()
  assert.equal(count.get()?.n, n)
}
test('contentless literal search backfills old inboxes across pages and respects scope and department', async (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const options = deps(async () => [])
  setup(db, options, 'Support')
  const add = db.prepare('insert into inbox values(?,?,?,?)')
  for (let i = 0; i < 300; i++) {
    const id = 'id' + i
    add.run(
      host,
      id,
      JSON.stringify({ ...ready, id, messages: [], subject: 'special-' + i, draft: undefined }),
      1,
    )
  }
  add.run(host, ticket.id, JSON.stringify(ready), 1)
  const other = { ...ready, id: 'other', subject: 'hidden text' }
  add.run(host, other.id, JSON.stringify({ ...other, department: 'Sales' }), 1)
  add.run('https://other.example', ticket.id, JSON.stringify({ ...ready, subject: 'forbidden' }), 1)
  const service = new Service(db, options)
  const verify = () => {
    for (const term of [
      '🍇🦉🐝',
      '🦉',
      'OR x*',
      '"a+b"',
      'ZÜRICH',
      'zür',
      '427',
      'l id-',
      'ubscription',
      'iginal DR',
      'after',
      'e\0a',
      '  ID-427   ',
    ]) {
      assert.deepEqual(service.searchTickets(term), [ticket.id], term)
    }
    for (const term of ['hidden text', 'forbidden', 'ABC OR "*"', 'draft original'])
      assert.deepEqual(service.searchTickets(term), [], term)
    assert.deepEqual(service.searchTickets('special-299'), ['id299'])
    assert.equal(service.searchTickets('').length, 301)
  }
  verify()
  await indexed(db, 301)
  verify()
  assert.equal(db.prepare('select body from ticketTerms limit 1').get()?.body, null)
  db.exec("delete from inbox where id='id1';vacuum")
  assert.equal(db.prepare('select count(*) as n from ticketDocuments').get()?.n, 300)
  assert.deepEqual(new Service(db, options).searchTickets('original'), [ticket.id])
})
for (const mode of ['files', 'sql'] as const)
  test(
    'encrypted ' + mode + ' refreshes edits and hides partial sync results over restarts',
    async (t) => {
      const root = mkdtempSync(join(tmpdir(), 'b3-ticket-search-'))
      const master = new DatabaseSync(':memory:')
      let remote = [ticket]
      const options = deps(async () => remote)
      const accounts = new Accounts(master, root, options)
      const id = randomUUID()
      let db = accounts.open(id)
      t.after(() => {
        db.close()
        master.close()
        rmSync(root, { recursive: true, force: true })
      })
      setup(db, options)
      db.prepare('insert into inbox values(?,?,?,?)').run(host, ticket.id, JSON.stringify(ready), 1)
      let service = new Service(db, options)
      await indexed(db, 1)
      service.moveStorage(mode)
      assert.deepEqual(service.searchTickets('original'), [ticket.id])
      await indexed(db, 1)
      await service.edit(ticket.id, 1, 'Manually edited answer')
      assert.deepEqual(service.searchTickets('original'), [])
      assert.deepEqual(service.searchTickets('manually edited'), [ticket.id])
      await indexed(db, 1)
      assert.deepEqual(service.searchTickets('manually edited'), [ticket.id])
      assert.equal(
        db.prepare('select count(*) as n from ticketTerms where ticketTerms match ?').get('ori')?.n,
        0,
      )
      remote = []
      await service.sync()
      assert.deepEqual(service.searchTickets('manually edited'), [])
      db.close()
      db = accounts.open(id)
      service = new Service(db, options)
      assert.equal(service.phoneItems().length, 0)
      assert.deepEqual(service.searchTickets('manually edited'), [])
      assert.equal(db.prepare('select count(*) as n from inbox').get()?.n, 1)
      remote = [ticket]
      await service.sync()
      assert.equal(service.phoneItems()[0].draft?.body, 'Manually edited answer')
      await indexed(db, 1)
      assert.deepEqual(service.searchTickets('manually edited'), [ticket.id])
      remote = []
      await service.sync()
      remote = [{ ...ticket, revision: 'two', subject: 'Changed question' }]
      await service.sync()
      assert.equal(service.phoneItems()[0].draft, undefined)
      await indexed(db, 1)
      assert.deepEqual(service.searchTickets('manually edited'), [])
      assert.deepEqual(service.searchTickets('changed question'), [ticket.id])
      assert.equal(db.prepare('select count(*) as n from hiddenInbox').get()?.n, 0)
    },
  )

test('out-of-department connector results never enter the account or search index', async (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const options = deps(async () => [
    ticket,
    { ...ticket, department: 'Sales', id: 'other', subject: 'restricted' },
  ])
  setup(db, options, 'Support')
  const service = new Service(db, options)
  await service.sync()
  await indexed(db, 1)
  assert.deepEqual(service.searchTickets('restricted'), [])
  assert.deepEqual(service.searchTickets('renewal'), [ticket.id])
  assert.equal(db.prepare('select count(*) as n from inbox').get()?.n, 1)
})
