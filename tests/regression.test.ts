import { test } from 'node:test'
import assert from 'node:assert/strict'
import { guideRevisions } from '../src/knowledge/revision'
import {
  pin,
  remembered,
  changedCases,
  runCases,
  runScope,
  type Suite,
} from '../src/knowledge/regression'
import type { Sample, Outcome } from '../src/knowledge/samples'
import type { Settings, Snapshot } from '../src/types'
const cases: Sample[] = ['refund', 'export'].map((question) => ({
  question,
  answer: 'private reply',
  department: 'Billing',
  subject: '',
}))
const settings = {
  department: 'Billing',
  mode: 'liveagent',
  host: 'https://test.example',
  provider: 'codex',
  codexPath: 'codex',
} as Settings
const scope = runScope({ accountId: 'account', settings } as Snapshot)
const result: Outcome = { reason: 'test', virtual: 'example', refs: ['example'], verdict: 'match' }
function suite(): Suite {
  return {
    cases,
    scope,
    department: 'Billing',
    results: [
      { ...result, revision: 'a' },
      { ...result, revision: 'b' },
    ],
  }
}
test('knowledge revision tracks relevant context, even a new source for a prior gap', () => {
  let content = ''
  const digest = () =>
    guideRevisions(settings, cases, (t) => {
      assert.equal(t.messages.length, 1)
      assert.equal(t.messages[0].role, 'customer')
      assert(!JSON.stringify(t).includes('private reply'))
      return t.messages[0].text === 'refund' && content
        ? [{ title: 'Terms', path: 'Guide', text: content }]
        : []
    })
  const before = digest()
  content = 'Original policy'
  const first = digest()
  assert.notEqual(before[0], first[0])
  assert.equal(first[1], before[1])
  content = 'Changed wording'
  assert.notEqual(first[0], digest()[0])
  assert.deepEqual(digest(), digest())
  assert.throws(
    () =>
      guideRevisions(settings, [...cases, { ...cases[0], department: 'Sales' }], () => {
        assert.fail()
      }),
    /department/,
  )
})
test('kept cases never bleed across accounts, departments, provider or security context', () => {
  const saved = suite()
  pin(saved)
  assert.equal(remembered(scope, 'Billing'), saved)
  assert(!remembered(scope, 'Sales'))
  for (const patch of [
    { accountId: 'other' },
    { settings: { ...settings, provider: 'claude' } },
    { security: { epoch: 3 } },
    { settings: { ...settings, host: 'new' } },
  ]) {
    assert(!remembered(runScope({ accountId: 'account', settings, ...patch } as Snapshot)))
  }
  pin()
  assert(!remembered(scope))
})
test('reopening only checks local revisions. Rerunning changed cases preserves unrelated answers and previous verdict', async () => {
  const sent: string[] = []
  const api = {
    guideRevision: async (_id: string, samples: Sample[]) =>
      samples.map((s) => (s.question === 'refund' ? 'a' : 'new')),
    backtest: async (_id: string, s: Sample) => {
      sent.push(s.question)
      return { ...result, verdict: 'partial' as const }
    },
  }
  const saved = suite()
  const changes = await changedCases(api, 'account', saved)
  assert.deepEqual(changes, [1])
  assert.deepEqual(sent, [])
  const rows = await runCases(
    api,
    'account',
    cases,
    saved.results,
    changes,
    () => false,
    () => {},
  )
  assert.deepEqual(sent, ['export'])
  assert.equal(rows[0], saved.results[0])
  assert.equal(rows[1].previous, 'match')
  assert.equal(rows[1].verdict, 'partial')
  assert.deepEqual(await changedCases(api, 'account', { ...saved, results: rows }), [])
})
test('cancel after lookup prevents the next provider call', async () => {
  let stop = false
  const api = {
    guideRevision: async () => {
      stop = true
      return ['a']
    },
    backtest: async () => assert.fail(),
  }
  assert.deepEqual(
    await runCases(
      api,
      'account',
      cases,
      [],
      [0, 1],
      () => stop,
      () => assert.fail(),
    ),
    [],
  )
})
