import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Knowledge } from '../src/knowledge/index'
import type { Ticket } from '../src/types'
test('account edits replace search results, persist across reindex and never change source files', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'edit-index-'))
  const db = new DatabaseSync(':memory:')
  t.after(() => {
    db.close()
    rmSync(root, { recursive: true, force: true })
  })
  const file = join(root, 'billing-guidance.md')
  writeFileSync(file, 'Original rate')
  const k = new Knowledge(db)
  k.rebuild(root)
  const [first] = k.list()
  const doc = k.read(first.id)
  const edit = k.save('', doc.id, doc.version, '# Replacement rate')!
  assert.throws(() => k.save('', doc.id, doc.version, 'Lost edit'))
  assert.throws(() => k.save('', doc.id, '', 'Bypass'))
  assert.equal(readFileSync(file, 'utf8'), 'Original rate')
  const ticket = { subject: 'Replacement', department: 'Billing', messages: [] } as unknown as Ticket
  assert.equal(k.search(ticket).length, 1)
  assert.equal(k.search({ ...ticket, department: 'Sales' }).length, 0)
  k.rebuild('')
  assert.equal(k.search(ticket).length, 0)
  assert.throws(() => k.read(doc.id))
  writeFileSync(file, 'New original')
  k.rebuild(root)
  assert.equal(k.read(doc.id).body, edit.body)
  assert.equal(k.save('', doc.id, edit.version, null)?.body, 'New original')
  const local = k.save('abc', '', '', '# Local note')!
  k.rebuild('', '', [], 'abc')
  assert.equal(k.read(local.id).body, local.body)
  k.rebuild('', '', [], 'different')
  assert.equal(k.list().length, 0)
})
