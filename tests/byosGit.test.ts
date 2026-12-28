import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { githubCall, githubTest } from '../src/byos/github'
import { createAdmin, createDevice, issuePolicy, verifyPolicy, seal, open } from '../src/security'
import { record, type Operation } from '../src/team/protocol'

const url = 'https://github.com/acme/knowledge',
  token = 'github_pat_mock'
const key = {
  host: 'https://private.example',
  department: 'marketing',
  id: 'k.' + 'a'.repeat(43),
  revision: 'b'.repeat(43),
}
const author = 'x'.repeat(43)
function fixture(t: TestContext) {
  const state = {
    private: true,
    repo: 'acme/knowledge',
    files: new Map<string, string>(),
    writes: 0,
    attempts: 0,
    fail: false,
    branches: true,
  }
  t.mock.method(globalThis, 'fetch', async (input: string, options: RequestInit) => {
    state.attempts++
    assert.equal(options.redirect, 'error')
    assert.equal(input.includes(token), false)
    assert.match(input, /^https:\/\/api\.github\.com\/repos\/acme\/knowledge/)
    assert.ok(
      ['Bearer ' + token, 'Bearer ghs_example', 'Bearer ghu_example'].includes(
        new Headers(options.headers).get('authorization')!,
      ),
    )
    if (state.fail) throw Error('secret contents')
    const path = input.slice('https://api.github.com/repos/acme/knowledge'.length)
    if (!path)
      return Response.json({
        full_name: state.repo,
        private: state.private,
        visibility: state.private ? 'private' : 'public',
        archived: false,
        disabled: false,
      })
    if (path === '/branches?per_page=1') return Response.json(state.branches ? [{ name: 'main' }] : [])
    assert.ok(path.startsWith('/contents/.b3/knowledge/k.'))
    const file = path.slice('/contents/'.length)
    if (options.method === 'PUT') {
      const body = JSON.parse(String(options.body))
      assert.deepEqual(Object.keys(body).sort(), ['content', 'message'])
      state.writes++
      if (state.files.has(file)) return Response.json({ message: 'secret details' }, { status: 422 })
      state.files.set(file, body.content)
      return Response.json({ content: { type: 'file', path: file } }, { status: 201 })
    }
    if (!state.files.has(file)) return Response.json({}, { status: 404 })
    return Response.json({
      path: file,
      type: 'file',
      encoding: 'base64',
      content: state.files.get(file),
    })
  })
  return state
}

test('GitHub stores immutable encrypted guidance for the department or company', async (t) => {
  const state = fixture(t)
  await githubTest(url, 'ghs_example')
  await githubTest(url, 'ghu_example')
  const device = createDevice('Device')
  const admin = createAdmin('Example')
  const p = await verifyPolicy(
    await issuePolicy(admin, {
      members: [{ device: device.device, departments: ['marketing'] }],
      providers: [],
      modes: [],
    }),
    admin.signingKey,
  )
  const call = (op: Operation) => githubCall(url, token, device.device.id, op)
  for (const company of [true, false]) {
    const k = { ...key, id: company ? 'k.c.' + 'c'.repeat(43) : key.id }
    const ctx = { id: 'secret topic', revision: '1', department: company ? '' : 'marketing' }
    const body = 'b3.1.' + (await seal(p, device, ctx, 'Private reply rules'))
    const save = { op: 'save' as const, key: k, version: 0, body }
    assert.deepEqual(await call({ op: 'read', keys: [k] }), [])
    await assert.rejects(githubCall(url, token, author, save), /signer/)
    const saved = record.parse(await call(save))
    assert.equal(saved.author, device.device.id)
    const loaded = await call({ op: 'read', keys: [k] })
    assert.deepEqual(loaded, [saved])
    assert.equal(await open(p, device, ctx, saved.body.slice(5)), 'Private reply rules')
    await assert.rejects(call(save), /existing guidance/)
  }
  assert.equal(state.files.size, 2)
  for (const [path, file] of state.files) {
    assert.doesNotMatch(
      path + Buffer.from(file, 'base64').toString('utf8'),
      /private\.example|marketing|secret topic|Private reply rules|github_pat_mock/,
    )
  }
  const file = [...state.files.keys()].find((path) => path.includes(key.id))!
  state.files.set(file, Buffer.from('raw private details').toString('base64'))
  await assert.rejects(call({ op: 'read', keys: [key] }), /^Error: Invalid encrypted GitHub guidance\.$/)
})

test('GitHub rejects ticket operations, plaintext, unsafe URLs and invalid credentials locally', async (t) => {
  const state = fixture(t)
  for (const bad of [
    url + '/extra',
    url + '.git',
    'https://github.com/owner/..',
    'http://github.com/acme/knowledge',
    'https://bad@github.com/acme/knowledge',
    url + '?secret=1',
  ])
    await assert.rejects(githubTest(bad, token))
  await assert.rejects(githubTest(url, 'ghp_classic'))
  for (const op of [
    { op: 'save', key, version: 0, body: 'private' },
    { op: 'save', key, version: 0, body: 'b3.1.x.y.z' },
    { op: 'read', keys: [{ ...key, id: author }] },
    { op: 'claim', key, version: 1 },
    { op: 'invalidate', key },
  ] as Operation[]) {
    await assert.rejects(githubCall(url, token, author, op))
  }
  assert.equal(state.attempts, 0)
})
test('GitHub checks repository identity and privacy before every access and hides transport errors', async (t) => {
  const state = fixture(t)
  await githubTest(url, token)
  state.private = false
  await assert.rejects(githubCall(url, token, author, { op: 'read', keys: [key] }), /private GitHub/)
  state.private = true
  state.repo = 'another/repo'
  await assert.rejects(githubTest(url, token), /private GitHub/)
  state.repo = 'acme/knowledge'
  state.branches = false
  await assert.rejects(githubTest(url, token), /Initialize/)
  state.fail = true
  await assert.rejects(
    githubTest(url, token),
    /^Error: GitHub request failed\. Check the repository before retrying\.$/,
  )
  assert.equal(state.writes, 0)
})
