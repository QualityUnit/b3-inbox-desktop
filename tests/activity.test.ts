import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Service, type Dependencies } from '../src/core/service'

test('activity persists measured Codex usage without guessing missing tokens or counting local edits', async (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const deps: Dependencies = {
    encrypt: (s) => s,
    decrypt: (s) => s,
    connect: () => ({
      async testConnection() {},
      async act() {},
      async list() {
        return [
          {
            source: 'liveagent',
            id: 'case',
            subject: 'Question',
            customer: 'person',
            department: 'Test',
            revision: 'one',
            updatedAt: '2026-01-02',
            messages: [],
          },
        ]
      },
    }),
    async generate(_path, _ticket, _evidence, _chat, previous, report) {
      if (!previous) report?.(128)
      return { body: 'Draft', reason: 'local', needsInput: false, group: 'test' }
    },
  }
  const service = new Service(db, deps)
  service.configure(
    {
      ...service.settings,
      host: 'https://example.test',
      mode: 'liveagent',
      provider: 'codex',
      key: 'test',
    },
    true,
  )
  await service.sync()
  await new Promise((resolve) => setImmediate(resolve))
  const first = await service.snapshot()
  assert.deepEqual(first.activity, { drafts: 1, revisions: 0, tokens: 128, measured: 1 })
  await service.edit('case', first.items[0].version, 'Manual change')
  await service.chat('case', (await service.snapshot()).items[0].version, 'Rewrite')
  const reopened = new Service(db, deps)
  assert.deepEqual((await reopened.snapshot()).activity, {
    drafts: 1,
    revisions: 1,
    tokens: 128,
    measured: 1,
  })
  reopened.configure({ ...reopened.settings, host: 'https://other.example', key: 'other' }, true)
  assert.deepEqual((await reopened.snapshot()).activity, {
    drafts: 0,
    revisions: 0,
    tokens: 0,
    measured: 0,
  })
})
