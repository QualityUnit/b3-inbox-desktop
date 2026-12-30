import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { symlinkSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { aggregate, archive, cutoff, History } from '../src/knowledge/history'
import { Knowledge } from '../src/knowledge/index'
import { demoTickets } from '../src/knowledge/demo'
import type { Settings } from '../src/types'
test('archived citations count independent eligible human cases only', (ctx) => {
  const root = mkdtempSync(join(tmpdir(), 'archive-'))
  ctx.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'state'))
  const file = join(root, 'state', 'scan.sqlite')
  const db = new DatabaseSync(file)
  db.exec(
    `create table api_found(ticket,created);create table outgoing(ticket,created,n,chat);create table replies(ticket,topics,articles,author,stamp);create table excluded(ticket);`,
  )
  for (const id of ['one', 'two', 'ai', 'old', 'deleted', 'zero', 'unknown', 'future', 'chat']) {
    const date =
      id === 'old'
        ? '2024-01-01T00:00:00Z'
        : id === 'future'
          ? '2027-01-01T00:00:00Z'
          : '2026-01-03T00:00:00Z'
    db.prepare('insert into api_found values(?,?)').run(id, date)
    if (id !== 'unknown')
      db.prepare('insert into outgoing values(?,?,?,?)').run(
        id,
        date,
        ['zero', 'chat'].includes(id) ? 0 : 1,
        Number(id === 'chat'),
      )
    db.prepare('insert into replies values(?,?,?,?,?)').run(
      id,
      'billing',
      '123456',
      id === 'ai' ? 'ai_agent' : 'agent',
      '2026-01-04T00:00:00Z',
    )
  }
  db.exec(
    "insert into excluded values('deleted');insert into replies select * from replies where ticket='one';insert into replies values('one','billing','999999','agent','2026-01-04T00:00:00Z')",
  )
  db.close()
  const report = aggregate(file, new Date('2026-01-05T00:00:00Z'))
  assert.equal(report.cases, 3)
  assert.equal(report.replies, 5)
  assert.deepEqual(report.monthly, { '2026-01': { total: 3, tagged: 3, billing: 3 } })
  assert.deepEqual(report.signals, [{ article: '123456', topic: 'billing', cases: 3 }])
  assert.equal(cutoff(new Date('2024-02-29T05:33:34Z')), '2022-02-28T05:33:34Z')
  const settings = {
    mode: 'liveagent',
    host: 'https://desk.example.test',
    department: '',
    knowledgeDir: root,
    learnHistory: true,
  } as Settings
  assert.equal(archive(settings), file)
  assert.equal(archive({ ...settings, host: 'https://another.example' }), file)
  const binding = join(root, 'state', 'archive.json')
  symlinkSync(join(root, 'missing.json'), binding)
  assert.equal(archive(settings), undefined)
  rmSync(binding)
  writeFileSync(binding, 'invalid')
  assert.equal(archive(settings), undefined)
  writeFileSync(binding, JSON.stringify({ host: settings.host }))
  assert.equal(archive(settings), file)
  for (const override of [
    { mode: 'gmail' as const },
    { host: 'https://other.example' },
    { department: 'billing' },
    { learnHistory: false },
  ])
    assert.equal(archive({ ...settings, ...override }), undefined)
  const local = new DatabaseSync(':memory:')
  writeFileSync(join(root, 'billing.md'), 'https://docs.example.test/123456-refund')
  new Knowledge(local).rebuild(root)
  const h = new History(local)
  h.report = { ...report, updated: new Date().toISOString() }
  const t = { ...demoTickets()[0], subject: 'Refund' }
  const sample = {
    title: 'Guide',
    text: 'https://docs.example.test/123456-refund',
    path: 'billing.md',
  }
  assert.match(h.rank(t, [sample])[0].path, /3 historical cases/)
  assert.equal(h.rank(t, [{ ...sample, path: 'Shared/billing.md' }])[0].path, 'Shared/billing.md')
  assert.equal(h.rank({ ...t, subject: 'Other' }, [sample])[0].path, sample.path)
  h.reset()
  assert.equal(h.rank(t, [sample])[0].path, sample.path)
})

test('curated workspaces exclude unrelated documents and scope department guidance', (ctx) => {
  const root = mkdtempSync(join(tmpdir(), 'guides-'))
  ctx.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'knowledge'))
  mkdirSync(join(root, 'scripts'))
  writeFileSync(join(root, 'knowledge', 'guide.md'), 'Public refunds guide')
  writeFileSync(join(root, 'billing-guidance.md'), 'Billing refunds guide')
  writeFileSync(join(root, 'AGENTS.md'), 'Agent refunds guide')
  writeFileSync(join(root, 'private.md'), 'Private refunds notes')
  const db = new DatabaseSync(':memory:')
  const index = new Knowledge(db)
  assert.equal(index.rebuild(root), 3)
  const sample = { ...demoTickets()[0], subject: 'Refunds', department: 'Support' }
  assert.equal(index.search(sample).length, 2)
  assert.equal(index.search({ ...sample, department: 'Billing' }).length, 3)
  db.close()
})
test('creation bounds include the whole UTC day, preserve later replies and count skipped tickets', (ctx) => {
  const root = mkdtempSync(join(tmpdir(), 'archive-'))
  ctx.after(() => rmSync(root, { recursive: true, force: true }))
  const file = join(root, 'scan.sqlite')
  const db = new DatabaseSync(file)
  db.exec(`create table api_found(ticket,created);create table outgoing(ticket,created,n,chat);create table replies(ticket,topics,articles,author,stamp);create table excluded(ticket);
 insert into api_found values('a','2022-01-03T00:00:00Z'),('b','2022-01-03T23:59:59Z'),('c','2022-01-04T00:00:00Z'),('d','2022-01-03T11:00:00Z');
 insert into outgoing select ticket,created,1,0 from api_found where ticket!='d';
 insert into replies select ticket,'billing','123456','agent','2022-01-05T00:00:00Z' from api_found`)
  db.close()
  const events: number[] = []
  const now = new Date('2026-03-04T00:00:00Z')
  const r = aggregate(file, now, { historyFrom: '2022-01-03', historyTo: '2022-01-03' }, (p) =>
    events.push(p.processed),
  )
  assert.equal(r.found, 3)
  assert.equal(r.cases, 2)
  assert.equal(r.replies, 2)
  assert.equal(events[0], 0)
  assert.equal(events.at(-1), 3)
  assert.equal(aggregate(file, now).found, 0)
  assert.throws(() => aggregate(file, now, { historyFrom: '2022-01-05', historyTo: '2022-01-03' }))
  const local = new DatabaseSync(':memory:')
  const index = new Knowledge(local)
  writeFileSync(join(root, 'a.md'), 'Refunds')
  writeFileSync(join(root, 'b.txt'), 'Billing')
  assert.equal(index.rebuild(root), 2)
  assert.equal(index.rebuild(root, '', ['txt']), 1)
  assert.equal(index.search({ ...demoTickets()[0], subject: 'Refunds', messages: [] }).length, 0)
  assert.equal(index.rebuild(root, '', []), 0)
  local.close()
})

test('rolling history follows the chosen month count and clamps calendar boundaries in UTC', () => {
  const end = new Date('2024-03-31T12:23:34Z')
  assert.equal(cutoff(end, 1), '2024-02-29T12:23:34Z')
  assert.equal(cutoff(end, 3), '2023-12-31T12:23:34Z')
  assert.equal(cutoff(end, 13), '2023-02-28T12:23:34Z')
  for (const n of [0, -1, 0.1, 1201]) assert.throws(() => cutoff(end, n))
})
