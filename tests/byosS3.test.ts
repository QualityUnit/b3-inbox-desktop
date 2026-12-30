import { S3Client } from '@aws-sdk/client-s3'
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs'
import { Readable } from 'node:stream'
import { s3Call, s3Origin, s3Test } from '../src/byos/s3'
import { type Operation } from '../src/team/protocol'
import type { StoredDraft } from '../src/team/transition'
const url = 'https://my-test.s3.eu-central-1.amazonaws.com'
const r2 = 'https://' + 'a'.repeat(32) + '.r2.cloudflarestorage.com/my-test'
const generic = 'https://objects.example.test:8443/my-test'
const key = {
  host: 'desk.example.test',
  department: 'marketing',
  id: 'A'.repeat(43),
  revision: 'B'.repeat(43),
}
const author = 'C'.repeat(43)
const draft = { op: 'save', key, version: 0, body: 'b3.1.header.payload.signature' } as const
const call = (op: Operation, device = author) => s3Call(url, 'team', device, op) as Promise<StoredDraft>
const read = () => s3Call(url, 'team', author, { op: 'read', keys: [key] }) as Promise<StoredDraft[]>
function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'b3s3-'))
  const old = process.env.AWS_SHARED_CREDENTIALS_FILE
  const filename = join(dir, 'credentials')
  process.env.AWS_SHARED_CREDENTIALS_FILE = filename
  const credentials = 'aws_access_key_id=test-key\naws_secret_access_key=test-secret\n'
  writeFileSync(
    filename,
    '[team]\n' +
      credentials +
      '[custom]\n' +
      credentials +
      'b3_endpoint=' +
      generic +
      '\n[r2]\n' +
      credentials +
      'b3_endpoint=' +
      r2 +
      '\n[bad]\n' +
      credentials +
      'credential_process=never-execute\n',
  )
  t.after(() => {
    if (old === undefined) delete process.env.AWS_SHARED_CREDENTIALS_FILE
    else process.env.AWS_SHARED_CREDENTIALS_FILE = old
    rmSync(dir, { recursive: true, force: true })
  })
  const client = new S3Client({
    region: 'us-east-1',
    credentials: { accessKeyId: 'x', secretAccessKey: 'x' },
  })
  const objects = new Map<string, { text: string; etag: string }>()
  const requests: string[] = []
  const state = { ignore: '', oversize: false, forbidden: false }
  let sequence = 0
  const prototype = Object.getPrototypeOf(client.config.requestHandler)
  t.mock.method(
    prototype,
    'handle',
    async (req: {
      method: string
      hostname: string
      path: string
      headers: Record<string, string>
      body: string
    }) => {
      requests.push(req.method + ' ' + req.hostname + req.path)
      const result = (statusCode: number, body: string, etag?: string) => ({
        response: {
          statusCode,
          headers: {
            'content-length': String(state.oversize ? 999999 : Buffer.byteLength(body)),
            ...(etag ? { etag } : {}),
          },
          body: Readable.from([Buffer.from(body)]),
        },
      })
      if (!req.headers.authorization?.includes('Credential=test-key/')) return result(403, '')
      if (state.forbidden) return result(403, '<Error><Code>AccessDenied</Code></Error>')
      const row = objects.get(req.path)
      if (req.method === 'GET')
        return row
          ? result(200, row.text, row.etag)
          : result(404, '<Error><Code>NoSuchKey</Code></Error>')
      const headers = Object.fromEntries(
        Object.entries(req.headers).map(([k, v]) => [k.toLowerCase(), v]),
      )
      if (req.method !== 'PUT' || !(headers['if-match'] || headers['if-none-match']))
        return result(403, '')
      if (
        (headers['if-none-match'] === '*' && row && state.ignore !== 'create') ||
        (headers['if-match'] && headers['if-match'] !== row?.etag && state.ignore !== 'edit')
      )
        return result(412, '<Error><Code>PreconditionFailed</Code></Error>')
      const etag = '"' + ++sequence + '"'
      objects.set(req.path, { text: req.body, etag })
      return result(200, '', etag)
    },
  )
  t.after(() => client.destroy())
  return { state, requests, objects }
}
test('bucket and credential validation fail before SDK access', async (t) => {
  const { requests } = fixture(t)
  for (const name of [
    'http://example.test/a',
    'https://user:pass@host.test/bucket',
    url + '?k=x',
    url + '/other',
    generic + '/x',
    url + '/',
  ])
    assert.throws(() => s3Origin(name))
  for (const p of ['bad', 'unknown', '../team', '']) await assert.rejects(s3Test(url, p), /credentials/)
  await assert.rejects(s3Test(generic, 'team'), /binding/)
  await assert.rejects(s3Test(r2, 'custom'), /binding/)
  await assert.rejects(call({ ...draft, body: 'raw draft' }), /sealed/)
  assert.equal(requests.length, 0)
})
test('conditional probe signs pinned AWS, R2 and private path-style requests', async (t) => {
  const { requests, state } = fixture(t)
  await s3Test(url, 'team')
  await s3Test(generic, 'custom')
  await s3Test(r2, 'r2')
  assert.ok(
    requests.some((r) => r.includes('my-test.s3.eu-central-1.amazonaws.com/b3-inbox/v1/probes/')),
  )
  assert.ok(requests.some((r) => r.includes('objects.example.test/my-test/b3-inbox/v1/probes/')))
  assert.ok(requests.some((r) => r.includes('.r2.cloudflarestorage.com/my-test/b3-inbox/v1/probes/')))
  for (const condition of ['create', 'edit']) {
    state.ignore = condition
    await assert.rejects(s3Test(url, 'team'), /ignores conditional/)
  }
})
test('S3 concurrent conditional writes produce one winner, hide claims and block uncertain replays', async (t) => {
  const { requests, objects } = fixture(t)
  const created = await Promise.allSettled([call(draft), call(draft)])
  assert.equal(created.filter((a) => a.status === 'fulfilled').length, 1)
  const [row] = await read()
  assert.equal(row.body, draft.body)
  assert.ok(!JSON.stringify([...objects]).includes(key.department))
  assert.ok(!requests.some((r) => r.includes(key.host) || r.includes(key.id)))
  const claim = { op: 'claim', key, version: row.version } as const
  const results = await Promise.allSettled([call(claim), call(claim)])
  const wins = results.filter((a) => a.status === 'fulfilled')
  assert.equal(wins.length, 1)
  const secret = wins[0].value.claim!
  assert.ok(!JSON.stringify([...objects]).includes(secret))
  assert.equal((await read())[0].claim, undefined)
  await assert.rejects(call({ op: 'sent', key, claim: 'not-the-token' }), /changed/)
  await assert.rejects(call({ op: 'sent', key, claim: secret }, 'D'.repeat(43)), /changed/)
  assert.equal((await call({ op: 'uncertain', key, claim: secret })).state, 'uncertain')
  await assert.rejects(call(draft), /changed/)
})
test('immutable company packages span desks and the transport rejects oversized or forbidden reads', async (t) => {
  const { state } = fixture(t)
  const company = { ...key, id: 'k.c.' + key.id }
  await call({ ...draft, key: company })
  await assert.rejects(call({ ...draft, key: company }), /changed/)
  await assert.rejects(call({ op: 'invalidate', key: company }), /sealed/)
  const op = { op: 'read', keys: [{ ...company, host: 'other', department: 'other' }] } as const
  const rows = await s3Call(url, 'team', author, { op: 'read', keys: [...op.keys] })
  assert.equal((rows as StoredDraft[])[0].body, draft.body)
  state.oversize = true
  await assert.rejects(s3Call(url, 'team', author, { op: 'read', keys: [company] }), /read failed/)
  state.oversize = false
  state.forbidden = true
  await assert.rejects(read(), /read failed/)
})

import { DatabaseSync } from 'node:sqlite'
import { Trust } from '../src/team/trust'
import { Service, type Dependencies } from '../src/core/service'
import { createAdmin, issuePolicy } from '../src/security'
import { RepoLogin } from '../src/byos/oauth'
test('enrolled account routes knowledge to GitHub and drafts and send claims to S3', async (t) => {
  const { objects } = fixture(t)
  const repo = 'https://github.com/acme/private'
  const githubToken = 'github_pat_' + 'a'.repeat(60)
  let content = '', savedPath = ''
  t.mock.method(globalThis, 'fetch', async (target: string, o: RequestInit) => {
    assert.ok(target.startsWith('https://api.github.com/repos/acme/private'))
    assert.equal((o.headers as Record<string, string>).Authorization, 'Bearer ' + githubToken)
    if (target.includes('/branches?')) return Response.json([{ name: 'main' }])
    if (!target.includes('/contents/'))
      return Response.json({
        full_name: 'acme/private',
        private: true,
        visibility: 'private',
        archived: false,
        disabled: false,
      })
    const path = target.split('/contents/')[1]
    assert.ok(path.startsWith('.b3/knowledge/k.'))
    if (o.method === 'PUT') {
      savedPath = path
      content = JSON.parse(String(o.body)).content
      return Response.json({ content: { path, type: 'file' } }, { status: 201 })
    }
    if (path !== savedPath) return new Response(null, { status: 404 })
    return Response.json({ path, type: 'file', encoding: 'base64', content })
  })
  const security = {
    encrypt: (s: string) => Buffer.from(s).toString('base64'),
    decrypt: (s: string) => Buffer.from(s, 'base64').toString(),
  }
  const trust = new Trust(new DatabaseSync(':memory:'), security)
  const admin = createAdmin('Acme')
  const host = 'https://helpdesk.example',
    department = 'support'
  const policy = await issuePolicy(admin, {
    members: [
      {
        device: trust.keys.device,
        access: {
          user: 'agent',
          company: 'reader',
          departments: [{ scope: JSON.stringify(['liveagent', host, department]), role: 'publisher' }],
        },
        departments: [JSON.stringify(['liveagent', host, department])],
      },
    ],
    providers: ['codex'],
    modes: ['github', 's3'],
    endpoints: [
      { mode: 's3', url },
      { mode: 'github', url: repo },
    ],
    requireTeam: true,
    allowExport: true,
  })
  await trust.install(admin.signingKey, policy)
  assert.throws(() => trust.authorize('github', repo + '-other'))
  let sent = 0
  const deps: Dependencies = {
    ...security,
    trust,
    connect: () => ({
      testConnection: async () => {},
      list: async () => [
        {
          id: 'ticket-123',
          source: 'liveagent',
          subject: 'Returns',
          department,
          revision: 'r1',
          updatedAt: '',
          customer: 'Customer',
          messages: [],
        },
      ],
      act: async () => {
        sent++
      },
    }),
    async generate() {
      return { body: 'Private answer', group: 'example', reason: 'local', needsInput: true }
    },
  }
  const db = new DatabaseSync(':memory:')
  const service = new Service(db, deps)
  service.configure(
    {
      ...service.settings,
      provider: 'codex',
      host,
      key: 'fake',
      mode: 'liveagent',
      liveWrites: true,
      mcpUrl: host + '/mcp',
      mcpToken: 'mock',
    },
    true,
  )
  await service.sync()
  await new Promise((r) => setImmediate(r))
  await service.setTeam(url, department, 'team', {
    mode: 's3',
    github: { url: repo, token: githubToken },
  })
  await service.guidance('returns', false, 'Ask about returns', 'publish')
  await service.guidance('returns', false, 'Ask about returns', 'use')
  assert.doesNotMatch(
    Buffer.from(content, 'base64').toString(),
    /Ask about returns|Private answer|ticket-123/,
  )
  assert.doesNotMatch(
    JSON.stringify([...objects.values()]),
    /Private answer|ticket-123|Ask about returns/,
  )
  await assert.rejects(service.reconnectRepo(repo + '-other', githubToken))
  await service.reconnectRepo(repo, githubToken)
  const state = await service.snapshot()
  assert.equal(state.team.github, repo)
  assert.ok(!JSON.stringify(state).includes(githubToken))
  assert.ok(state.items[0].team)
  await service.act(
    [{ id: 'ticket-123', version: state.items[0].version, action: 'send' }],
    undefined,
    () => true,
  )
  assert.equal(sent, 1)
  assert.match(JSON.stringify([...objects.values()]), /sent/)
  await service.setTeam('', '', '')
  await service.setTeam(repo, department, githubToken, { mode: 'github' })
  assert.equal(await service.guidance('returns', false), 'Ask about returns')
  assert.equal((await new Service(db, deps).snapshot()).team.mode, 'github')
})
test('GitHub App device login keeps credentials in the main process and respects polling delays', async (t) => {
  const auth = new RepoLogin()
  let now = 1000,
    tries = 0
  t.mock.method(Date, 'now', () => now)
  t.mock.method(globalThis, 'fetch', async (target: string, o: RequestInit) => {
    assert.equal(o.redirect, 'error')
    if (target.endsWith('/device/code'))
      return Response.json({
        user_code: 'TEST-CODE',
        device_code: 'hidden',
        interval: 5,
        expires_in: 900,
      })
    tries++
    return Response.json(
      tries === 1 ? { error: 'slow_down' } : { access_token: 'ghu_' + 'a'.repeat(40) },
    )
  })
  const login = await auth.start('client-123')
  assert.doesNotMatch(JSON.stringify(login), /hidden/)
  assert.equal(await auth.poll(login.id), false)
  now += 5000
  assert.equal(await auth.poll(login.id), false)
  now += 5000
  assert.equal(await auth.poll(login.id), false)
  assert.equal(tries, 1)
  now += 5000
  assert.equal(await auth.poll(login.id), true)
  assert.match(auth.resolve(login.id), /^ghu_/)
  now += 1000000
  assert.throws(() => auth.resolve(login.id))
})
