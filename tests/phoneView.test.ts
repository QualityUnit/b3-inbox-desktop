import test from 'node:test'
import assert from 'node:assert/strict'
import { PhoneView } from '../src/mobile/view'
import { Trust } from '../src/team/trust'
import { createAdmin, issuePolicy } from '../src/security'
import { DatabaseSync } from 'node:sqlite'
import type { Item, Settings } from '../src/types'
test('phone consent is confined to approved scopes, selected versions, account and policy', async () => {
  const trust = new Trust(new DatabaseSync(':memory:'), { encrypt: (s) => s, decrypt: (s) => s })
  const view = new PhoneView(trust)
  const settings = { mode: 'liveagent', host: 'desk' } as Settings
  const draft = {
    source: 'liveagent',
    subject: 'Question',
    department: 'support',
    status: 'ready',
    id: 'sensitive',
    version: 7,
    draft: { body: 'Reply' },
    customer: 'sensitive',
    messages: [{ text: 'internal' }],
  } as Item
  const select = () => view.select('inbox', settings, [draft], [{ id: draft.id, version: 7 }])
  const read = () => view.read('inbox', settings, [draft, { ...draft, id: 'other' }])
  assert.equal(read(), null)
  select()
  const id = read()!.items[0].id
  assert.match(id, /^[A-Za-z0-9_-]{22}$/)
  assert.deepEqual(read()?.items, [{ id, version: 7, actions: [], subject: 'Question', body: 'Reply' }])
  assert.equal(view.read('inbox', settings, [{ ...draft, version: 8 }]), null)
  select()
  assert.equal(view.read('other', settings, [draft]), null)
  assert.equal(read(), null)
  const admin = createAdmin('Acme')
  const policy = {
    modes: [],
    providers: [],
    members: [
      { device: trust.keys.device, departments: [JSON.stringify(['liveagent', 'desk', 'support'])] },
    ],
  }
  const first = await issuePolicy(admin, policy)
  await trust.install(admin.signingKey, first)
  assert.throws(select)
  const next = await issuePolicy(admin, { ...policy, allowMobile: true }, first)
  await trust.install(admin.signingKey, next)
  select()
  assert.ok(read())
  const edit = () => view.select('inbox', settings, [draft], [{ id: draft.id, version: 7 }], ['edit'])
  assert.throws(edit)
  const enabled = await issuePolicy(
    admin,
    { ...policy, allowMobile: true, allowMobileActions: ['edit'] },
    next,
  )
  await trust.install(admin.signingKey, enabled)
  edit()
  assert.deepEqual(read()?.items[0].actions, ['edit'])
  assert.throws(() => view.select('inbox', settings, [draft], [{ id: draft.id, version: 7 }], ['send']))
  select()
  assert.equal(view.read('inbox', settings, [{ ...draft, department: 'other' }]), null)
  select()
  await trust.install(admin.signingKey, await issuePolicy(admin, policy, enabled))
  assert.equal(read(), null)
})

test('calls-only access keeps every draft private and expires on workspace change', () => {
  const view = new PhoneView(
    new Trust(new DatabaseSync(':memory:'), { encrypt: (s) => s, decrypt: (s) => s }),
  )
  const settings = { mode: 'liveagent', host: 'desk' } as Settings
  assert.throws(() => view.select('inbox', settings, [], []))
  view.select('inbox', settings, [], [], [], true)
  const draft = { id: 'secret', status: 'ready', version: 1, draft: { body: 'private' } } as Item
  assert.deepEqual(view.read('inbox', settings, [draft]), { accountId: 'inbox', items: [] })
  assert.equal(view.read('other', settings, []), null)
  assert.equal(view.read('inbox', settings, []), null)
})
