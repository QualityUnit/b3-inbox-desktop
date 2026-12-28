import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Service, type Dependencies } from '../src/core/service'
test('Reader, publisher, and private notes stay isolated when permissions change', async () => {
  const db = new DatabaseSync(':memory:')
  const deps: Dependencies = {
    encrypt: (s) => Buffer.from(s).toString('base64'),
    decrypt: (s) => Buffer.from(s, 'base64').toString(),
    connect() {
      throw Error()
    },
    async generate() {
      throw Error()
    },
  }
  const service = new Service(db, deps)
  const doc = service.saveGuide('', '', '# Company billing')!
  const access = { user: 'anna', company: 'reader', departments: [{ scope: '', role: 'reader' }] }
  deps.trust = {
    keys: { device: { id: 'device' } },
    policy: () => ({
      company: 'org',
      members: [{ device: { id: 'device' }, departments: [access.departments[0].scope], access }],
    }),
  } as unknown as Dependencies['trust']
  const list = () => service.guideShelf({ action: 'list', personal: true })
  const move = () =>
    service.guideShelf({ action: 'move', personal: false, id: doc.id, folder: 'Support' })
  assert.throws(move, /permission/)
  assert.throws(() => service.saveGuide(doc.id, doc.version, 'bad'), /Read only/)
  const note = service.guideShelf({ action: 'save', id: '', version: '', body: '# Privateonlyxyz' })
    .notes[0]
  assert.equal(service.guides().length, 1)
  assert.equal((await service.searchGuides('Privateonlyxyz', 'hybrid')).length, 0)
  assert.throws(() => service.guide(note.id))
  assert.ok(!JSON.stringify(db.prepare('select * from privateNotes').all()).includes('Privateonlyxyz'))
  const update = () =>
    service.guideShelf({ action: 'save', id: note.id, version: note.version, body: 'changed' })
  access.user = 'bob'
  assert.equal(list().notes.length, 0)
  assert.throws(update)
  access.user = 'anna'
  assert.equal(list().notes[0].body, note.body)
  update()
  assert.throws(update)
  access.company = 'contributor'
  assert.throws(move)
  access.company = 'publisher'
  assert.equal(move().folders[doc.id], 'Support')
  assert.deepEqual(service.guide(doc.id), doc)
  service.settings.department = 'support'
  access.departments[0].scope = JSON.stringify([service.settings.mode, service.settings.host, 'support'])
  assert.throws(move)
  access.departments[0].role = 'publisher'
  assert.equal(move().folders[doc.id], 'Support')
  db.close()
})
