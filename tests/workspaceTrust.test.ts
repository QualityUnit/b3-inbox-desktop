import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Trust, WorkspaceTrust } from '../src/team/trust'
import { createAdmin, issuePolicy } from '../src/security'
const cipher = {
  encrypt: (s: string) => Buffer.from(s).toString('base64'),
  decrypt: (s: string) => Buffer.from(s, 'base64').toString(),
}
test('workspace approvals use separate device keys and reject cross-company policies after restart', async (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const personal = new Trust(db, cipher)
  const registry = new WorkspaceTrust(db, cipher, personal)
  assert.throws(() => registry.get('alpha'))
  await registry.prepare('alpha')
  await registry.prepare('beta')
  const a = registry.get('alpha'),
    b = registry.get('beta')
  assert.equal(new Set([a, b, personal].map((t) => t.keys.device.id)).size, 3)
  const owner = createAdmin('alpha')
  const signed = await issuePolicy(owner, {
    members: [a, b].map((t) => ({ device: t.keys.device, departments: [] })),
    modes: ['cloud'],
    providers: ['codex'],
    allowExport: false,
  })
  await a.install(owner.signingKey, signed)
  await assert.rejects(b.install(owner.signingKey, signed), /another organization/)
  const restart = new WorkspaceTrust(db, cipher, new Trust(db, cipher))
  await restart.prepare('beta')
  await restart.prepare('alpha')
  assert.equal(restart.get('alpha').status().company, 'alpha')
  assert.equal(restart.get('alpha').keys.device.id, a.keys.device.id)
  assert.equal(restart.get('beta').status().company, undefined)
  assert.equal(restart.get('').status().company, undefined)
})
