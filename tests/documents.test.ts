import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import {
  DocumentImports,
  parseDocument,
  readDocument,
  type DocumentSource,
} from '../src/connectors/documents'
import { bounded, wordText } from '../src/connectors/documentText'
import { Knowledge } from '../src/knowledge'
import type { Settings } from '../src/types'
const google: DocumentSource = {
  provider: 'google',
  url: 'https://docs.google.com/document/d/guide_12/edit?usp=sharing',
}
const point: DocumentSource = {
  provider: 'sharepoint',
  url: 'https://example.sharepoint.com/:w:/r/sites/Support/Shared%20Documents/Files/Policy.txt?sig=private',
}
const scope = 'https://www.googleapis.com/auth/drive.readonly'
function login(t: TestContext, route: (url: URL, init: RequestInit) => Response, grant?: string) {
  const local = fetch
  let challenge = '',
    request = ''
  t.mock.method(globalThis, 'fetch', async (input: string, init: RequestInit) => {
    const u = new URL(input)
    if (u.hostname === 'oauth2.googleapis.com' || u.hostname === 'login.microsoftonline.com') {
      assert.equal(init.redirect, 'error')
      assert.equal(init.method, 'POST')
      const params = init.body as URLSearchParams
      assert.ok(!params.has('client_secret'))
      assert.equal(
        createHash('sha256').update(params.get('code_verifier')!).digest('base64url'),
        challenge,
      )
      return Response.json({ token_type: 'Bearer', scope: grant ?? request, access_token: 'access' })
    }
    assert.equal(init.method ?? 'GET', 'GET')
    assert.equal(
      new Headers(init.headers).get('authorization'),
      u.hostname === 'example.sharepoint.com' ? null : 'Bearer access',
    )
    assert.equal(init.redirect, u.pathname.endsWith('/content') ? 'manual' : 'error')
    return route(u, init)
  })
  return {
    google: async () => ({ client_id: 'client', client_secret: 'secret' }),
    microsoft: '23ef9867-56da-42eb-a6b8-81032757cfbf',
    open: async (url: string) => {
      const auth = new URL(url)
      request = auth.searchParams.get('scope')!
      assert.equal(request, auth.hostname === 'accounts.google.com' ? scope : 'Sites.Read.All')
      assert.equal(auth.searchParams.get('code_challenge_method'), 'S256')
      challenge = auth.searchParams.get('code_challenge')!
      const back = new URL(auth.searchParams.get('redirect_uri')!)
      assert.equal(back.hostname, '127.0.0.1')
      back.searchParams.set('code', 'fake')
      assert.equal((await local(back)).status, 400)
      back.searchParams.set('state', auth.searchParams.get('state')!)
      assert.equal((await local(back)).status, 200)
    },
  }
}
test('only explicit Google files and direct SharePoint document URLs are accepted', () => {
  assert.deepEqual(parseDocument(google), { fileId: 'guide_12' })
  assert.deepEqual(parseDocument({ ...google, url: 'https://drive.google.com/file/d/report1/view' }), {
    fileId: 'report1',
  })
  assert.deepEqual(parseDocument(point), {
    host: 'example.sharepoint.com',
    site: 'sites/Support',
    path: ['sites', 'Support', 'Shared Documents', 'Files', 'Policy.txt'],
  })
  for (const url of [
    'https://docs.google.com.evil.example/document/d/guide_12',
    'https://drive.google.com/drive/folders/guide_12',
    'https://user@docs.google.com/document/d/id_123',
    'http://docs.google.com/document/d/id_123',
  ])
    assert.throws(() => parseDocument({ ...google, url }))
  for (const url of [
    'https://example.sharepoint.com.evil.example/sites/A/B/C.txt',
    'https://example.sharepoint.com/sites/A/B/file.exe',
    'https://example.sharepoint.com/sites/A/B/file%2Fname.md',
    'https://example.sharepoint.com/:w:/s/short',
  ])
    assert.throws(() => parseDocument({ ...point, url }))
})
test('selected Docs export requires review, stays scoped to one account and protects local edits', async (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const knowledge = new Knowledge(db)
  const settings = { mode: 'liveagent', host: 'https://desk.example', department: 'Support' } as Settings
  const account = {
    settings,
    guides: () => knowledge.list(),
    guide: (id: string) => knowledge.read(id),
    saveGuide: (id: string, version: string, body: string | null) =>
      knowledge.save('scope', id, version, body),
  }
  let text = 'First policy'
  const importer = new DocumentImports(
    db,
    login(t, (url) => {
      assert.equal(url.origin, 'https://www.googleapis.com')
      if (url.pathname === '/drive/v3/files/guide_12')
        return Response.json({
          id: 'guide_12',
          name: 'Refunds',
          mimeType: 'application/vnd.google-apps.document',
          trashed: false,
        })
      assert.equal(url.pathname, '/drive/v3/files/guide_12/export')
      assert.equal(url.searchParams.get('mimeType'), 'text/plain')
      return new Response(text)
    }),
  )
  const preview = () => importer.preview('account-1', () => account, google)
  const discarded = await preview()
  importer.discard(discarded.key)
  assert.throws(() => importer.save(account, discarded.key), /again/)
  const first = await preview()
  assert.deepEqual(first.body, '# Refunds\n\nFirst policy')
  assert.equal(first.update, false)
  assert.equal(knowledge.count(), 0)
  assert.throws(() => importer.save({ ...account }, first.key), /again/)
  importer.save(account, first.key)
  assert.throws(() => importer.save(account, first.key), /again/)
  assert.equal(knowledge.count(), 1)
  text = 'Current policy'
  const update = await preview()
  assert.equal(update.update, true)
  importer.save(account, update.key)
  const [entry] = knowledge.list()
  assert.equal(knowledge.count(), 1)
  assert.equal(account.guide(entry.id).body, '# Refunds\n\nCurrent policy')
  const stale = await preview()
  account.saveGuide(entry.id, account.guide(entry.id).version, 'New local edit')
  assert.throws(() => importer.save(account, stale.key), /changed/)
  await assert.rejects(preview(), /local edits/)
  assert.equal(account.guide(entry.id).body, 'New local edit')
  knowledge.rebuild('', '', [], 'different-department')
  assert.equal(knowledge.count(), 0)
})
test('Graph tokens stay on Graph, signed SharePoint downloads stay on the selected tenant', async (t) => {
  let host = 'example.sharepoint.com',
    downloads = 0
  const config = login(t, (url) => {
    assert.ok(!url.href.includes('private'))
    if (url.hostname === 'example.sharepoint.com') {
      downloads++
      return new Response('Policy text')
    }
    assert.equal(url.origin, 'https://graph.microsoft.com')
    if (url.pathname === '/v1.0/sites/example.sharepoint.com:/sites/Support')
      return Response.json({ id: 'example.sharepoint.com,abc,123' })
    if (url.pathname.endsWith('/drives'))
      return Response.json({
        value: [
          {
            webUrl: 'https://example.sharepoint.com/sites/Support/Shared%20Documents',
            id: 'b!drive-id',
          },
        ],
      })
    if (url.pathname === '/v1.0/drives/b!drive-id/root:/Files/Policy.txt')
      return Response.json({ id: 'file123', name: 'Policy.txt', file: {}, size: 10 })
    assert.equal(url.pathname, '/v1.0/drives/b!drive-id/items/file123/content')
    return Response.redirect('https://' + host + '/download?access=signed')
  })
  assert.equal((await readDocument(point, config)).body, '# Policy.txt\n\nPolicy text')
  host = 'evil.sharepoint.com'
  await assert.rejects(readDocument(point, config), /Cannot read/)
  assert.equal(downloads, 1)
})
test('unexpected write scopes cannot be used to fetch a file', async (t) => {
  let fetches = 0
  const config = login(
    t,
    () => {
      fetches++
      return new Response()
    },
    scope + ' https://www.googleapis.com/auth/drive',
  )
  await assert.rejects(readDocument(google, config), /Sign-in failed/)
  assert.equal(fetches, 0)
})
test('file size checks work even without Content-Length and Word extraction excludes tracked deletions', async () => {
  await assert.rejects(bounded(new Response('too large'), 4), /large/)
  await assert.rejects(
    bounded(new Response('hello', { headers: { 'Content-Length': '512' } }), 16),
    /large/,
  )
  const doc = Buffer.from(
    'UEsDBBQAAAAIAJ2dm12zZLhLlAAAAPsAAAARAAAAd29yZC9kb2N1bWVudC54bWxtj9sKwjAMhl+l7MJLM0UE69xD+AZ17Q6wpiHpqHt71wke0JsvhP/7IamStqGZvMOo7n5E0elS9DGSBpCmd97INpDDJWsDexOXlTtIgS1xaJzIgJ0fYV+WR/BmwKKukr4FO+dJGZwR66trJ7SiNsbTWbGLE6NUkKNMXkmvlnXjR/lUKmvmH/1b2h3+SrTyeRK8360fUEsBAhQDFAAAAAgAnZ2bXbNkuEuUAAAA+wAAABEAAAAAAAAAAAAAAIABAAAAAHdvcmQvZG9jdW1lbnQueG1sUEsFBgAAAAABAAEAPwAAAMMAAAAAAA==',
    'base64',
  )
  assert.equal(await wordText(doc), 'Refunds & returns\n14 days')
  await assert.rejects(wordText(Buffer.from('invalid')))
})
