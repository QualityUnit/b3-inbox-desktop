import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Service } from '../src/core/service'
for (const text of ['Draft', 'My edit']) {
  test('manual send uses the exact reviewed version and rejects replay – ' + text, async (t) => {
    const db = new DatabaseSync(':memory:')
    t.after(() => db.close())
    const sent: string[] = []
    const service = new Service(db, {
      encrypt: (v) => v,
      decrypt: (v) => v,
      connect: () => ({
        async testConnection() {},
        async list() {
          return [
            {
              id: 'case',
              subject: 'Question',
              customer: 'person',
              department: 'Test',
              revision: 'r',
              updatedAt: '2026-01-02',
              messages: [],
              source: 'liveagent' as const,
            },
          ]
        },
        async act(_, action, body) {
          assert.equal(action, 'send')
          sent.push(body)
        },
      }),
      async generate() {
        return { body: 'Draft', reason: 'local', needsInput: false, group: 'test' }
      },
    })
    service.configure(
      {
        ...service.settings,
        host: 'https://example.test',
        mode: 'liveagent',
        provider: 'codex',
        key: 'test',
        liveWrites: true,
        mcpUrl: 'https://example.test/mcp',
        mcpToken: 'mock',
        target: 10,
      },
      true,
    )
    await service.sync()
    await new Promise((r) => setImmediate(r))
    const { id, version } = (await service.snapshot()).items[0]
    await assert.rejects(service.sendReviewed(id, version, text, () => false))
    await assert.rejects(service.sendReviewed(id, version, ' ', () => true))
    await assert.rejects(service.sendReviewed(id, version + 1, text, () => true))
    assert.deepEqual(sent, [])
    await service.sendReviewed(id, version, text, () => true)
    await assert.rejects(service.sendReviewed(id, version, text, () => true))
    assert.deepEqual(sent, [text])
  })
}
