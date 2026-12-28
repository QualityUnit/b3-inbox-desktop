import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const { clients } = createRequire(import.meta.url)('../scripts/mail-clients.cjs')
test('desktop mail registrations allow only public identifiers', () => {
  const google = '12345-test.apps.googleusercontent.com'
  const microsoft = 'a61d1e4d-ee62-47ac-9ae0-c4af85b45875'
  assert.deepEqual(clients({ GMAIL_CLIENT_SECRET: 'never', OUTLOOK_CLIENT_SECRET: 'never' }), {})
  assert.deepEqual(clients({ B3_GOOGLE_PUBLIC_ID: google, B3_OUTLOOK_PUBLIC_ID: microsoft }), {
    google,
    microsoft,
  })
  const exported = JSON.stringify({ installed: { client_id: google, client_secret: 'never' } })
  assert.throws(() => clients({ B3_GOOGLE_DESKTOP_JSON: exported }), /Only public IDs/)
  for (const field of ['B3_GOOGLE_PUBLIC_ID', 'B3_OUTLOOK_PUBLIC_ID']) {
    for (const value of [exported, 'secret', 'invalid', [google]])
      assert.throws(() => clients({ [field]: value }), /Invalid/)
  }
})
