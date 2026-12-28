import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { conversationRequest, archiveView } from '../src/knowledge/conversations'
import { importConversationFile } from '../src/knowledge/conversation-file'
import { plainAccounts } from '../src/storage/payloads'
import { openEncrypted } from '../src/storage/local'
import { Knowledge } from '../src/knowledge'

const scope = { host: 'https://example.test', mode: 'liveagent' as const, department: '' }
const thread = {
  host: scope.host,
  source: scope.mode,
  department: 'Support',
  created: '2025-01-02T00:15:00+02:00',
  id: '001',
  subject: 'Missing invoice',
  channel: 'email',
  messages: [
    { role: 'customer', text: 'Send invoice to private@example.test', at: '2025-01-02T00:15:00+02:00' },
    { role: 'note', text: 'Internal account detail' },
    {
      role: 'agent',
      text: 'Open Billing to download invoices.\nAPI key: privateExample\n--\nsignature',
    },
    { role: 'customer', text: 'Thank you' },
  ],
}
const list = { op: 'list', pending: false, offset: 0 }
test('local history stays isolated from the draft queue and guide search pending human review', () => {
  const db = new DatabaseSync(':memory:')
  const knowledge = new Knowledge(db)
  const run = (input: unknown) => conversationRequest(db, scope, input)
  const first = run({
    op: 'import',
    rows: [thread, thread, { ...thread, id: '2', created: '2025-01-02' }],
    from: '2025-01-01',
    to: '2025-01-01',
  })
  assert.equal(first.imported, 1)
  assert.equal(first.skipped, 2)
  const summary = run(list)
  assert.equal(summary.total, 1)
  assert.equal(summary.pending, 1)
  assert.equal(summary.rows[0].cluster, 'Invoices')
  assert.doesNotMatch(JSON.stringify(summary), /privateExample|private@/)
  const result = run({ op: 'read', id: '001' })
  assert.deepEqual(result.thread, thread)
  assert.match(result.suggestion!, /download invoices/)
  assert.doesNotMatch(result.suggestion!, /private@|Internal account|privateExample|signature/)
  assert.equal(knowledge.count(), 0)
  assert.equal(db.prepare("select 1 from sqlite_schema where name='inbox'").get(), undefined)
  const guide = knowledge.save(
    JSON.stringify([scope.mode, scope.host, '']),
    '',
    '',
    '# Approved advice\nOpen Billing to download invoices.',
  )
  run({ op: 'dismiss', id: '001' })
  assert.equal(run(list).pending, 0)
  assert.equal(run({ op: 'read', id: '001' }).suggestion, undefined)
  assert.equal(run({ op: 'import', rows: [thread] }).imported, 0)
  assert.throws(() => run({ op: 'clear' }))
  assert.equal(run({ op: 'clear', confirm: true }).total, 0)
  assert.equal(knowledge.read(guide!.id).edited, true)
  db.close()
})
test('invalid rows roll back each batch, and department, host, provider, and encryption boundaries hold', () => {
  const db = new DatabaseSync(':memory:')
  const run = (input: unknown) => conversationRequest(db, scope, input)
  for (const invalid of [
    { host: 'https://wrong.example' },
    { source: 'zendesk' },
    { created: '2023-02-29' },
    { messages: [{ role: 'unknown', text: 'invalid' }] },
  ]) {
    assert.throws(() => run({ op: 'import', rows: [thread, { ...thread, id: 'other', ...invalid }] }))
    assert.equal(run(list).total, 0)
  }
  assert.throws(() => run({ op: 'import', rows: Array(65).fill(thread) }))
  assert.throws(() => run({ op: 'import', rows: [thread], from: '2025-01-03', to: '2025-01-01' }))
  const dept = { ...scope, department: 'Support' }
  conversationRequest(db, dept, { op: 'import', rows: [thread] })
  assert.throws(() =>
    conversationRequest(db, dept, { op: 'import', rows: [{ ...thread, department: 'Sales' }] }),
  )
  assert.throws(() => conversationRequest(db, dept, { op: 'samples', department: 'Sales' }))
  assert.equal(run(list).total, 0)
  assert.throws(() => run({ op: 'read', id: thread.id }))
  assert.deepEqual(archiveView(db, scope, 'tag').groups, [])
  assert.deepEqual(archiveView(db, dept, 'tag').groups, [{ label: 'billing', n: 1 }])
  run({ op: 'clear', confirm: true })
  assert.equal(conversationRequest(db, dept, list).total, 1)
  assert.throws(() => conversationRequest(db, { ...scope, mode: 'demo' }, list))
  plainAccounts.add(db)
  assert.throws(() => run({ op: 'import', rows: [thread] }), /encrypted/)
  assert.deepEqual(archiveView(db, dept, 'tag').groups, [])
  db.close()
})
test('read-only map deduplicates old previews and restores them after clearing the import', () => {
  const db = new DatabaseSync(':memory:')
  db.exec(
    'create table localArchive(id text primary key,host text,code text,subject text,preview text,department text,created text,tag text,cluster text,replies text)',
  )
  db.prepare('insert into localArchive values(?,?,?,?,?,?,?,?,?,?)').run(
    thread.id,
    scope.host,
    'CODE',
    'Old',
    'Old text',
    '',
    '2025-01-01',
    'chat',
    'Chat',
    '[["chat"]]',
  )
  assert.deepEqual(archiveView(db, scope, 'cluster').groups, [{ label: 'Chat', n: 1 }])
  assert.equal(archiveView(db, scope, 'tag', 'chat').rows[0].channel, 'chat')
  conversationRequest(db, scope, { op: 'import', rows: [thread] })
  assert.deepEqual(archiveView(db, scope, 'cluster').groups, [{ label: 'Invoices', n: 1 }])
  assert.deepEqual(archiveView(db, scope, 'tag').groups, [{ label: 'billing', n: 1 }])
  const preview = archiveView(db, scope, 'cluster', 'Invoices').rows[0]
  assert.equal(preview.id, '001')
  assert.equal(preview.n, 1)
  assert.doesNotMatch(preview.preview, /Internal account|privateExample/)
  assert.throws(() => archiveView(db, scope, 'other'))
  assert.throws(() => archiveView(db, scope, 'tag', 'chat', -1))
  conversationRequest(db, scope, { op: 'clear', confirm: true })
  assert.equal(archiveView(db, scope, 'cluster', 'Chat').rows[0].preview, 'Old text')
  db.close()
})
test('only human answers form learning and backtest pairs, restricted to the requested department and newest 100', () => {
  const db = new DatabaseSync(':memory:')
  const run = (input: unknown) => conversationRequest(db, scope, input)
  const bot = {
    ...thread,
    id: 'bot',
    messages: [thread.messages[0], { role: 'assistant', text: 'Bot message' }, thread.messages[2]],
  }
  run({ op: 'import', rows: [bot, { ...thread, id: 'sales', department: 'Sales' }] })
  assert.equal(run(list).pending, 1)
  assert.equal(run({ op: 'read', id: 'bot' }).suggestion, undefined)
  assert.deepEqual(run({ op: 'samples', department: 'Support' }).samples, [])
  for (let k = 0; k < 2; k++)
    run({ op: 'import', rows: Array.from({ length: 60 }, (_, i) => ({ ...thread, id: k + '_' + i })) })
  const samples = run({ op: 'samples', department: 'Support' }).samples!
  assert.equal(samples.length, 100)
  assert.ok(
    samples.every(
      (x) =>
        x.department === 'Support' &&
        x.answer === thread.messages[2].text &&
        x.question === thread.messages[0].text,
    ),
  )
  assert.equal(run({ op: 'samples', department: 'Sales' }).samples?.length, 1)
  db.close()
})
test('UTF-8 JSONL streams in bounded batches, reports progress, supports cancellation and safe parse errors', async () => {
  const data = Array.from({ length: 133 }, (_, i) => ({
    ...thread,
    id: String(i),
    subject: 'Multilingual 🔍 č š ľ',
  }))
  const file = new Blob(['\ufeff', data.map((x) => JSON.stringify(x)).join('\r\n')])
  const sizes: number[] = [],
    progress: number[] = []
  const submit = async (batch: unknown[]) => {
    sizes.push(batch.length)
    return { imported: batch.length }
  }
  const signal = new AbortController().signal
  const stats = await importConversationFile(
    file,
    'tickets.jsonl',
    submit,
    (x) => progress.push(x.read),
    signal,
  )
  assert.deepEqual(stats, { read: 133, imported: 133, skipped: 0 })
  assert.deepEqual(sizes, [64, 64, 5])
  assert.deepEqual(progress, [64, 128, 133])
  assert.equal(
    (
      await importConversationFile(
        new Blob([JSON.stringify([thread])]),
        'array.json',
        submit,
        () => {},
        signal,
      )
    ).read,
    1,
  )
  const abort = new AbortController()
  await assert.rejects(
    importConversationFile(file, 'tickets.jsonl', submit, () => abort.abort(), abort.signal),
    /abort/i,
  )
  await assert.rejects(
    importConversationFile(new Blob(['bad-private']), 'bad.jsonl', submit, () => {}, signal),
    /^Error: Invalid JSON on line 1\.$/,
  )
  await assert.rejects(
    importConversationFile(new Blob(['\n']), 'empty.jsonl', submit, () => {}, signal),
    /No tickets/,
  )
  await assert.rejects(
    importConversationFile(
      new Blob(['x'.repeat(2_000_000)]),
      'oversize.jsonl',
      submit,
      () => {},
      signal,
    ),
    /1.9 MB/,
  )
})
test('encrypted account persists archive on reopen without plaintext message bodies', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'b3-archive-')),
    path = join(dir, 'a.sqlite')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const security = {
    encrypt: (s: string) => Buffer.from(s).toString('base64'),
    decrypt: (s: string) => Buffer.from(s, 'base64').toString(),
  }
  let db = openEncrypted(path, security)
  conversationRequest(db, scope, { op: 'import', rows: [thread] })
  db.close()
  assert.ok(!readFileSync(path).includes('private@example.test'))
  db = openEncrypted(path, security)
  assert.deepEqual(conversationRequest(db, scope, { op: 'read', id: '001' }).thread, thread)
  db.close()
})
