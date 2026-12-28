import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Knowledge } from '../src/knowledge'

test('hybrid search reranks phrases, merges chunks and respects syntax', async () => {
  const db = new DatabaseSync(':memory:')
  const kb = new Knowledge(db)
  kb.save('', '', '', '# Other\nHow to reset a forgotten password.')
  const main = kb.save('', '', '', '# Reset password\nRead this.\n## Reset password\nFor admins.')!
  const hits = await kb.finder.find('reset password', 'hybrid')
  assert.equal(hits.length, 2)
  assert.equal(hits[0].id, main.id)
  assert.equal((await kb.finder.find('"reset password" NOT forgotten', 'syntax')).length, 1)
  assert.equal((await kb.finder.find('admin* OR missing', 'syntax'))[0].id, main.id)
  await assert.rejects(kb.finder.find('"unfinished', 'syntax'), /quotes/)
  db.close()
})

test('concept matches refresh on save, deletion and scope changes', async () => {
  const db = new DatabaseSync(':memory:')
  const kb = new Knowledge(db)
  const guide = kb.save('a', '', '', '# Policy\nRefunds within a week.')!
  const find = () => kb.finder.find('money back', 'vector')
  assert.match((await find())[0].excerpt, /Refunds/)
  const updated = kb.save('a', guide.id, guide.version, '# Policy\nAccount access')!
  assert.deepEqual(await find(), [])
  kb.save('a', updated.id, updated.version, null)
  assert.deepEqual(await kb.finder.find('login', 'hybrid'), [])
  kb.save('a', '', '', '# Refunds')
  assert.equal((await find()).length, 1)
  kb.rebuild('', '', [], 'b')
  assert.deepEqual(await find(), [])
  db.close()
})

test('guide history is bounded, scoped, conflict-safe and deleted with the guide', () => {
  const db = new DatabaseSync(':memory:')
  const kb = new Knowledge(db)
  let doc = kb.save('support', '', '', 'v0')!
  for (let i = 1; i <= 12; i++) doc = kb.save('support', doc.id, doc.version, 'v' + i)!
  assert.equal(kb.history('support', doc.id).length, 10)
  assert.equal(kb.history('support', doc.id)[0].body, 'v11')
  assert.equal(kb.history('other', doc.id).length, 0)
  assert.throws(() => kb.save('support', doc.id, 'stale', 'wrong'))
  const prior = kb.history('support', doc.id)[0]
  doc = kb.save('support', doc.id, doc.version, prior.body)!
  assert.equal(doc.body, 'v11')
  assert.equal(kb.history('support', doc.id)[0].body, 'v12')
  kb.save('support', doc.id, doc.version, null)
  assert.equal(db.prepare('select count(*) as n from guideHistory').get()?.n, 0)
  db.close()
})
