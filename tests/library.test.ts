import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { crawl, publicAddress, section, Websites } from '../src/knowledge/website'
import { Knowledge } from '../src/knowledge/index'
import { askLibrary } from '../src/agents/library'
import type { Settings } from '../src/types'
const url = 'https://example.com/docs/'
test('website imports stay under one HTTPS section, ignore active content and deduplicate', async () => {
  for (const bad of [
    'http://example.com',
    'https://user@example.com',
    'https://localhost',
    'https://127.0.0.1',
    'https://example.com:8443',
    'https://example.com/?token=abc',
    'https://example.com/%2f',
  ])
    assert.throws(() => section(bad))
  for (const ip of ['127.0.0.1', '169.254.169.254', '10.1.1.1', '192.168.0.1', '100.64.10.1', '::1'])
    assert.throws(() => publicAddress(ip))
  const pages = await crawl(url, async (page) => ({
    html:
      page === url
        ? '<title>Support</title><script>hidden</script><a href="policy#returns">Terms</a><a href="policy">Same</a><a href="/docs2">Other</a><a href="https://other.example.com/docs/">Other</a><a href="../secret">Other</a>'
        : '<p>Returns &amp; refunds</p>',
  }))
  assert.deepEqual(pages.pages, [url, url + 'policy'])
  assert.match(pages.body, /Returns & refunds/)
  assert.doesNotMatch(pages.body, /hidden/)
  await assert.rejects(crawl(url, async () => ({ redirect: 'https://other.example.com/docs/' })))
  const large = await crawl(url, async () => ({
    html: Array.from({ length: 60 }, (_, n) => '<a href="' + n + '">item</a>').join(''),
  }))
  assert.equal(large.pages.length, 50)
  assert.ok(large.limited)
})
test('website preview is scoped, temporary and inert, scheduled refresh preserves local changes', async () => {
  const db = new DatabaseSync(':memory:')
  const index = new Knowledge(db)
  let body = 'Apple',
    skipped = 0
  const sites = new Websites(db, index, async () => ({ body, skipped, limited: false, pages: [url] }))
  const request = (action: unknown, scope = 'one') => sites.request(scope, action, () => {})
  const { preview } = await request({ action: 'preview', url })
  assert.equal(index.count(), 0)
  const save = { action: 'save', token: preview!.token, minutes: 60 }
  await assert.rejects(request(save, 'two'))
  await assert.rejects(request({ ...save, minutes: 1 }))
  await request(save)
  await assert.rejects(request(save))
  assert.equal(index.count(), 1)
  const id = index.list()[0].id
  const tick = async () => {
    db.prepare("update websiteSources set data=json_set(data,'$.next',0)").run()
    await sites.tick('one', () => {})
  }
  body = 'Orange'
  await tick()
  assert.equal(index.read(id).body, 'Orange')
  skipped = 1
  body = 'Plum'
  await tick()
  assert.equal(index.read(id).body, 'Orange')
  skipped = 0
  index.save('one', id, index.read(id).version, 'Pear')
  await tick()
  assert.equal(index.read(id).body, 'Pear')
  await request({ action: 'stop', url })
  assert.equal(sites.list('one').length, 0)
  assert.equal(index.read(id).body, 'Pear')
  db.close()
})
test('knowledge chat only retrieves requested passages and never accepts a website from agent output', async () => {
  let calls = 0
  const answer = await askLibrary(
    {} as Settings,
    { question: 'What is covered?', history: [] },
    async (q, mode) => {
      assert.equal(q, 'policy')
      assert.equal(mode, 'hybrid')
      return [{ title: 'Warranty', text: 'Fictional policy', path: 'Guide.md' }]
    },
    () => assert.fail(),
    () => 'guide',
    () => {},
    async (_, data) => {
      const params = JSON.parse(data)
      assert.equal(params.references.length, calls++)
      return {
        group: calls === 1 ? 'kb.search' : 'website',
        body: calls === 1 ? 'policy' : '1440',
        reason: 'https://untrusted.example/',
        needsInput: false,
      }
    },
  )
  assert.equal(answer.sources[0].id, 'guide')
  assert.equal('website' in answer, false)
})
