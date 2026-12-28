import { test } from 'node:test'
import assert from 'node:assert/strict'
import { askView } from '../src/agents/view'
import type { Item, Settings } from '../src/types'
const settings = { provider: 'codex', mode: 'liveagent', department: 'marketing' } as Settings
const input = {
  provider: 'codex',
  question: 'How many refund requests?',
  tickets: Array.from({ length: 300 }, (_, i) => [String(i), 1]),
  view: 'Inbox',
  history: [],
}
const read = (id: string) =>
  ({
    id,
    source: 'liveagent',
    version: 1,
    subject: 'Support ticket',
    department: 'marketing',
    status: 'queued',
    customer: 'private-contact',
    messages: [
      { role: 'note', text: 'private-note' },
      { role: 'customer', text: Number(id) % 2 ? 'refund please' : 'hello' },
    ],
  }) as Item
const search = { group: 'tickets.search', body: 'refund', reason: 'count', needsInput: false }
test('view assistant counts the full filter, bounds excerpts and excludes notes', async () => {
  let calls = 0
  const result = await askView(
    settings,
    input,
    read,
    () => {},
    async (_, payload) => {
      const data = JSON.parse(payload)
      assert.equal(data.scope.total, 300)
      assert.doesNotMatch(payload, /private-contact|private-note/)
      if (!calls++) {
        assert.doesNotMatch(payload, /refund please/)
        return search
      }
      assert.equal(data.searches[0].matches, 150)
      assert.equal(data.searches[0].examples.length, 8)
      return { ...search, group: 'answer', body: '150' }
    },
  )
  assert.equal(result.answer, '150')
  assert.equal(result.searches[0].matches, 150)
})
test('views reject invalid scope, stale provider, policy changes and repeated searches', async () => {
  const plan = async () => search
  const check = () => {}
  await assert.rejects(
    askView(settings, { ...input, provider: 'claude' }, read, check, plan),
    /connected/,
  )
  await assert.rejects(
    askView(settings, input, (id) => ({ ...read(id), department: 'other' }), check, plan),
    /scope/,
  )
  await assert.rejects(askView(settings, input, read, check, plan), /limit/)
  let denied = false
  await assert.rejects(
    askView(
      settings,
      input,
      read,
      () => {
        if (denied) throw Error('revoked')
      },
      async () => {
        denied = true
        return search
      },
    ),
    /revoked/,
  )
})
