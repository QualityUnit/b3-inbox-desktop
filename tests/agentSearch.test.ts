import { evidenceRevision } from '../src/knowledge/revision'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { researchDraft } from '../src/agents/search'
import { context, instructions, ticketTask } from '../src/agents/shared'
import { Service, type Dependencies } from '../src/core/service'
import { allowedGuide } from '../src/knowledge'
import type { Ticket } from '../src/types'
const ticket: Ticket = {
  id: 'secret-ticket',
  source: 'liveagent',
  subject: 'Question',
  customer: 'private-contact',
  department: 'opaque',
  messages: [{ role: 'customer', text: 'How do I proceed?' }],
  revision: 'r1',
  updatedAt: '2026-01-01',
}
const answer = {
  body: 'Please confirm your receipt.',
  needsInput: false,
  group: 'Payment',
  reason: 'See policy',
}
const request = { ...answer, group: 'kb.search', body: 'reimbursement' }
test('only agent requests retrieve knowledge, no initial passages or connector details', async () => {
  const prompts: string[] = []
  const result = await researchDraft(
    async (refs, steps) => {
      prompts.push(context(ticket, refs, [], undefined, steps))
      return [request, { ...request, group: 'kb.syntax', body: '"payment reversal"' }, answer][
        steps.length
      ]
    },
    async (query, mode) => {
      if (mode === 'hybrid') {
        assert.equal(query, 'reimbursement')
        return []
      }
      assert.equal(mode, 'syntax')
      return [{ path: 'secret-path', title: 'Policy', text: 'Request a receipt' }]
    },
  )
  assert.match(instructions, /kb.search/)
  assert.equal(prompts.length, 3)
  assert.equal(JSON.parse(prompts[0]).references, undefined)
  assert.equal(JSON.parse(prompts[1]).knowledgeSearch.queries[0].added, 0)
  assert.equal(JSON.parse(prompts[2]).knowledgeSearch.remaining, 0)
  assert.equal(JSON.parse(prompts[2]).references[0].text, 'Request a receipt')
  assert.doesNotMatch(prompts.join(''), /secret-ticket|private-contact|secret-path/)
  assert.deepEqual(result.draft, answer)
})
test('unrequested searches, loops, malformed actions and excess queries cannot become replies', async () => {
  const none = await researchDraft(
    async () => answer,
    async () => assert.fail(),
  )
  assert.deepEqual(none.evidence, [])
  for (const group of ['kb.shell', 'kb.send', 'kb.readfile']) {
    await assert.rejects(
      researchDraft(
        async () => ({ ...request, group }),
        async () => assert.fail(),
      ),
      /invalid/,
    )
  }
  let calls = 0
  await assert.rejects(
    researchDraft(
      async () => request,
      async () => {
        calls++
        return []
      },
    ),
    /repeated/,
  )
  assert.equal(calls, 1)
  await assert.rejects(
    researchDraft(
      async (_, steps) => ({ ...request, body: 'question ' + steps.length }),
      async () => [],
    ),
    /limit/,
  )
  assert.equal(allowedGuide('Shared\\sales-guidance.md', 'opaque', 'Billing'), false)
  assert.equal(allowedGuide('Shared/billing-guidance.md', 'opaque', 'Billing'), true)
})
for (const provider of ['codex', 'claude', 'kiro', 'opencode', 'gemini'] as const) {
  test(
    provider + ' uses scoped knowledge only on request, records evidence and respects per-call limits',
    async (t) => {
      const dir = mkdtempSync(join(tmpdir(), 'b3-search-'))
      const db = new DatabaseSync(':memory:')
      t.after(() => {
        db.close()
        rmSync(dir, { recursive: true, force: true })
      })
      writeFileSync(join(dir, 'billing-guidance.md'), '# Billing\nReimbursement requires a receipt.')
      writeFileSync(join(dir, 'sales-guidance.md'), '# Sales\nReimbursement includes secret exception.')
      const turns: string[] = []
      const generate: Dependencies['generate'] = async (_, row, refs, chat, prior, meter, steps) => {
        turns.push(context(row, refs, chat, prior, steps))
        meter?.(10)
        assert.equal(row.department, 'Billing')
        if (chat.at(-1)?.discussion) {
          const prompt = chat.at(-1)!.text
          if (prompt === 'Make it shorter, please.')
            return {
              ...answer,
              group: 'draft.revise',
              body: 'Receipt, please.',
              reason: 'Shortened the draft.',
            }
          if (prompt === 'Prepare a new answer as I suggested.')
            return {
              ...answer,
              group: 'draft.review',
              needsInput: true,
              reason: 'Deadline omitted until confirmed.',
              body: 'Please send your receipt so we can confirm the deadline.',
            }
          if (prompt === 'Add the deadline.')
            return {
              ...answer,
              group: 'draft.revise',
              needsInput: true,
              reason: 'Which date?',
              body: 'Do not overwrite.',
            }
        }
        return steps?.length ? answer : request
      }
      const service = new Service(db, {
        encrypt: (v) => v,
        decrypt: (v) => v,
        connect: () => ({
          async departments() {
            return [{ id: 'opaque', name: 'Billing' }]
          },
          async list() {
            return [ticket]
          },
          async testConnection() {},
          async act() {
            throw Error('No writes')
          },
        }),
        generate,
        generateClaude: generate,
        extra: { kiro: generate, opencode: generate, gemini: generate },
      })
      service.configure(
        {
          ...service.settings,
          provider,
          mode: 'liveagent',
          host: 'https://test.example',
          key: 'test',
          target: 1,
          knowledgeDir: dir,
          dailyDraftLimit: 2,
        },
        true,
      )
      await service.sync()
      for (let n = 0; n < 40 && service.busy; n++) await new Promise((r) => setImmediate(r))
      const snap = await service.snapshot()
      const item = snap.items[0]
      assert.equal(turns.length, 2)
      assert.equal(JSON.parse(turns[0]).references, undefined)
      assert.match(turns[1], /requires a receipt/)
      assert.doesNotMatch(turns[1], /secret exception/)
      assert.equal(item.searches?.[0].query, request.body)
      assert.equal(item.draft?.body, answer.body)
      assert.equal(snap.activity.tokens, 20)
      assert.equal(snap.autoDraftsToday, 2)
      const sample = { question: 'How do I proceed?', answer: 'Human answer', department: 'opaque' }
      const replay = await service.guideRevision([
        { ...sample, searches: item.searches },
        { ...sample, searches: undefined },
      ])
      assert.equal(replay[0], evidenceRevision(item.evidence))
      assert.equal(replay.length, 2)
      assert.equal(turns.length, 2)
      const question = 'Which policy applies?\nWhat is missing?'
      await service.discuss(item.id, item.version, question)
      const discussed = (await service.snapshot()).items[0]
      assert.deepEqual(discussed.draft, item.draft)
      assert.equal(discussed.status, item.status)
      assert.deepEqual(discussed.evidence, item.evidence)
      assert.equal(discussed.chat.at(-1)?.provider, provider)
      assert.equal(discussed.chat.at(-1)?.text, answer.body)
      assert.equal(JSON.parse(turns[2]).reviewerChat[0].text, question)
      assert.match(ticketTask(JSON.parse(turns[2]).reviewerChat), /private ticket discussion/)
      assert.match(turns[3], /requires a receipt/)
      assert.doesNotMatch(turns[3], /secret exception/)
      await assert.rejects(service.discuss(item.id, item.version, 'Stale request'), /changed/)
      const file = { name: 'example.txt', text: 'Fictional attachment content' }
      await service.discuss(item.id, discussed.version, 'Explain that.', file)
      assert.match(turns[4], /Fictional attachment content/)
      assert.doesNotMatch(
        JSON.stringify((await service.snapshot()).items),
        /Fictional attachment content/,
      )
      assert.equal(JSON.parse(turns[4]).reviewerChat[1].text, answer.body)
      const second = await service.snapshot()
      assert.equal(second.discussionUsage?.turns, 2)
      assert.equal(second.discussionUsage?.tokens, 40)
      await service.chat(item.id, second.items[0].version, 'Shorten')
      assert.doesNotMatch(turns[6], /Fictional attachment content/)
      assert.equal(ticketTask(JSON.parse(turns[6]).reviewerChat), instructions)
      const before = (await service.snapshot()).items[0]
      await service.reviseSelected(item.id, before.version, 'Review file', file)
      assert.match(turns[8], /Fictional attachment content/)
      assert.doesNotMatch(
        JSON.stringify((await service.snapshot()).items),
        /Fictional attachment content/,
      )
      assert.equal(JSON.parse(turns[2]).references, undefined)
      const prior = await service.snapshot()
      const current = prior.items[0]
      const count = turns.length
      const version = await service.discuss(current.id, current.version, 'Make it shorter, please.')
      const edited = await service.snapshot()
      assert.equal(turns.length, count + 1)
      assert.equal(version, edited.items[0].version)
      assert.equal(edited.items[0].draft?.body, 'Receipt, please.')
      assert.equal(edited.items[0].draft?.group, current.draft?.group)
      assert.equal(edited.items[0].chat.at(-1)?.text, 'Shortened the draft.')
      assert.deepEqual(edited.items[0].evidence, current.evidence)
      assert.equal(edited.activity.revisions, prior.activity.revisions + 1)
      assert.deepEqual(edited.discussionUsage, prior.discussionUsage)
      assert.equal(await service.undoRevisions([{ id: current.id, version }]), 1)
      const restored = (await service.snapshot()).items[0]
      assert.deepEqual(restored.draft, current.draft)
      assert.equal(await service.discuss(current.id, restored.version, 'Add the deadline.'), undefined)
      const clarified = (await service.snapshot()).items[0]
      assert.deepEqual(clarified.draft, current.draft)
      assert.equal(clarified.chat.at(-1)?.text, 'Which date?')
      assert.equal(clarified.chat.at(-1)?.draftChange, 'unchanged')
      await service.discuss(current.id, clarified.version, 'Prepare a new answer as I suggested.')
      const proposed = (await service.snapshot()).items[0]
      assert.equal(proposed.draft?.body, 'Please send your receipt so we can confirm the deadline.')
      assert.equal(proposed.draft.needsInput, true)
      assert.equal(proposed.status, 'review')
      assert.equal(proposed.chat.at(-1)?.draftChange, 'review')
      assert.equal(proposed.chat.at(-1)?.text, 'Deadline omitted until confirmed.')
      assert.equal((await service.snapshot()).autoDraftsToday, 2)
    },
  )
}
