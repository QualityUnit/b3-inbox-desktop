import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clusters } from '../src/knowledge/topics'
import { metrics, pair } from '../src/knowledge/samples'
import { evaluate } from '../src/knowledge/backtest'
import type { Ticket, Settings } from '../src/types'
test('groups paraphrases and sparse local terms without losing tickets', () => {
  const rows = clusters(
    [
      'Money back',
      'Reimburse this purchase',
      'Router offline',
      'Router offline again',
      'Webhook settings',
      'Webhook settings issue',
      'Unique case',
    ].map((subject, i) => ({ subject, text: '', group: '', id: String(i) })),
  )
  assert.deepEqual(rows.find((r) => r.label === 'Refunds')?.ids, ['0', '1'])
  assert.deepEqual(rows.find((r) => r.label.includes('router'))?.ids, ['2', '3'])
  assert.deepEqual(rows.flatMap((r) => r.ids).sort(), ['0', '1', '2', '3', '4', '5', '6'])
})
const settings = { department: 'Billing', mode: 'liveagent' } as Settings
const input = {
  subject: 'Refund',
  department: 'Billing',
  question: 'Can I get my money back?',
  answer: 'Human reference answer',
}
const draft = { body: 'Ask for the receipt', reason: 'guide', group: 'Refund', needsInput: false }
const references = [{ title: 'Refunds', path: 'private-path', text: 'Request proof of purchase' }]
test('keeps reference, notes, later turns and paths out of blind generation and checks scope', async () => {
  const sample = pair({
    subject: input.subject,
    department: input.department,
    messages: [
      { role: 'customer', text: input.question },
      { role: 'note', text: 'private note' },
      { role: 'agent', text: input.answer },
      { role: 'customer', text: 'Later' },
    ],
  } as Ticket)
  assert.deepEqual(sample, input)
  const seen: string[] = []
  const result = await evaluate(
    settings,
    sample,
    async (t) => {
      assert.deepEqual(t.messages, [{ role: 'customer', text: input.question }])
      assert.doesNotMatch(JSON.stringify(t), /Human reference|private note|Later/)
      seen.push('draft')
      return { draft, evidence: references }
    },
    async (_, raw) => {
      assert.equal(JSON.parse(raw).human, input.answer)
      assert.doesNotMatch(raw, /private-path/)
      seen.push('score')
      return { ...draft, group: 'match' }
    },
  )
  assert.deepEqual(seen, ['draft', 'score'])
  assert.equal(result.verdict, 'match')
  await assert.rejects(
    evaluate(settings, { ...input, department: 'Sales' }, async () => ({ draft, evidence: [] })),
  )
})
test('knowledge gaps count against coverage and unscorable cases stay separate', async () => {
  const gap = await evaluate(
    settings,
    input,
    async () => ({ draft, evidence: [] }),
    async () => {
      throw Error('Must not invent evidence')
    },
  )
  assert.equal(gap.verdict, 'gap')
  const partial = await evaluate(
    settings,
    input,
    async () => ({ draft: { ...draft, needsInput: true }, evidence: references }),
    async () => ({ ...draft, group: 'match' }),
  )
  assert.equal(partial.verdict, 'partial')
  assert.deepEqual(
    metrics([gap, partial, { ...gap, verdict: 'match' }, { ...gap, verdict: 'unscorable' }]),
    { matches: 1, scored: 3, excluded: 1, percent: 33.3 },
  )
  assert.equal(metrics([]).percent, null)
})
