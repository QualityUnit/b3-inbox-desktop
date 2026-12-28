import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Timeline } from '../src/knowledge/timeline'
import { overlap } from '../src/knowledge/overlap'
import type { Item } from '../src/types'
test('timeline isolates accounts, tracks changed topics, and removes closed tickets', () => {
  const db = new DatabaseSync(':memory:'),
    log = new Timeline(db)
  const t = {
    id: 'a',
    department: 'Sales',
    subject: 'Refund',
    messages: [{ role: 'customer', text: 'Sensitive words' }],
    evidence: [{ path: 'refund.md' }],
    status: 'ready',
  } as Item
  const b = { ...t, id: 'b', subject: 'Password reset' }
  const docs = new Map([['refund.md', 'Refund']])
  log.record('one', [t, b], 10)
  log.record('one', [t, b], 11)
  log.record('one', [{ ...t, subject: 'Invoice' }, b], 12)
  log.record('one', [{ ...t, status: 'resolved' }, b], 13)
  assert.equal(log.read('two', '', docs).frames.length, 0)
  assert.equal(log.read('one', 'Billing', docs).frames[0].entries.length, 0)
  const report = log.read('one', 'Sales', docs)
  assert.ok(!JSON.stringify(report).includes('Sensitive'))
  const { frames } = overlap(report)
  assert.equal(frames.length, 3)
  assert.equal(frames[0].tickets[0].matched, true)
  assert.equal(frames[0].tickets[0].label, 'Refunds')
  assert.equal(frames[1].tickets[0].label, 'Invoices')
  assert.deepEqual(frames[0].tickets[1], frames[2].tickets[0])
  assert.equal(frames[2].tickets.length, 1)
  db.close()
})
