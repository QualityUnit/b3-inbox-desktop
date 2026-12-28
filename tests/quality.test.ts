import test from 'node:test'
import assert from 'node:assert/strict'
import { inspectDraft } from '../src/knowledge/quality'
const source = (text: string) => ({ text, path: 'guide.md', title: 'Guide' })

test('draft diagnostics tie passages to excerpts in the supplied evidence only', () => {
  const text = 'Refunds are available for 14 days.'
  const sources = [source('You can export conversations in CSV.'), source('Terms apply. ' + text)]
  const r = inspectDraft('Hi Maya,\n\n' + text + '\nBest,\nThe team', sources, false)
  assert.equal(r.confidence, 'Strong')
  assert.equal(r.matched, 1)
  assert.deepEqual(r.findings[0].match, { source: 1, excerpt: text })
  assert.equal(inspectDraft(text, [], false).confidence, 'Low')
  assert.equal(inspectDraft(text, sources, true).confidence, 'Partial')
  assert.equal(inspectDraft('', sources, false).matched, 0)
})
test('editing price, URL or duration triggers a live warning and cannot borrow details from another passage', () => {
  const text = 'The annual membership costs $29.'
  const original = source(
    text +
      ' See our refund policy at https://example.org/Refund. Refunds take 5 days. Coupons cost $49.',
  )
  const edits = [
    'The annual membership costs $49.',
    'The annual membership costs €29.',
    'See our refund policy at https://example.org/refund.',
    'Refunds take 5 weeks.',
  ]
  for (const edit of edits) {
    const r = inspectDraft(edit, [original], false)
    assert.equal(r.matched, 0)
    assert.match(r.findings[0].warning!, /number, time period or link/)
  }
  assert.equal(inspectDraft(text, [original], false).matched, 1)
})
test('conflicting evidence is flagged without presenting matching words as policy approval', () => {
  const text = 'We offer invoice refunds.'
  const denied = source('We do not offer invoice refunds.')
  assert.match(inspectDraft(text, [denied], false).findings[0].warning!, /permits/)
  for (const [proposal, alternative] of [
    [text, denied.text],
    ['Trial period lasts 30 days.', 'Trial period lasts 15 days.'],
  ]) {
    const result = inspectDraft(proposal, [source(proposal), source(alternative)], false)
    assert.equal(result.confidence, 'Low')
    assert.equal(result.findings[0].alternative?.source, 1)
    assert.match(result.findings[0].warning!, /disagree/)
  }
})
test('mixed evidence, long texts and unicode remain scoped and visibly partial', () => {
  const text = 'Faktúru môžete stiahnuť.'
  const r = inspectDraft(text + ' No refunds are possible.', [source(text)], false)
  assert.equal(r.matched, 1)
  assert.equal(r.confidence, 'Partial')
  const large = inspectDraft((text + ' ').repeat(10000), [source(text)], false)
  assert.equal(large.findings.length, 24)
  assert.equal(large.confidence, 'Partial')
  assert.match(large.gaps[0], /partially/)
})

test('only explicit past ISO expiry markers exclude a guide', () => {
  const text = 'Submit receipts for reimbursement.'
  const check = (marker: string) =>
    inspectDraft(text, [source(marker + '\n' + text)], false, '2026-03-01')
  assert.equal(check('Valid until 2026-03-01').confidence, 'Strong')
  assert.equal(check('Updated 2014-03-02').confidence, 'Strong')
  assert.equal(check('Expires 2026-02-31').confidence, 'Strong')
  const expired = check('Expires on: 2026-02-28')
  assert.equal(expired.matched, 0)
  assert.match(expired.gaps[0], /expiry/)
})
