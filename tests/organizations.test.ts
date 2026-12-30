import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { dashboard, desktopAuthorization } from '../src/connectors/organizationLogin'
import { Organizations, cloudSync, type Binding } from '../src/core/organizations'
import { createAdmin, issuePolicy } from '../src/security'
import { Trust } from '../src/team/trust'
import { Service } from '../src/core/service'

const code = () => randomBytes(32).toString('base64url')
const id = () => randomBytes(32).toString('hex')
const cipher = {
  encrypt: (v: string) => Buffer.from(v).toString('base64'),
  decrypt: (v: string) => Buffer.from(v, 'base64').toString(),
}
const browserFetch = globalThis.fetch
function callback(address: string) {
  const url = new URL(address)
  assert.equal(url.origin + url.pathname, dashboard + '/desktop')
  assert.equal(url.search, '')
  const p = new URLSearchParams(url.hash.substring(1))
  assert.deepEqual([...p.keys()].sort(), ['challenge', 'device', 'port', 'state'])
  const state = p.get('state')!,
    origin = 'http://127.0.0.1:' + p.get('port')
  assert.match(state, /^[\w-]{43}$/)
  return {
    state,
    origin,
    challenge: p.get('challenge'),
    link: origin + '/desktop?state=' + state + '&code=' + code(),
  }
}
test('loopback sign-in validates state, callback path and duplicates and uses S256', async () => {
  let pending = '',
    challenge = '',
    address = ''
  const result = await desktopAuthorization(
    async (url) => {
      const info = callback(url)
      address = info.link
      challenge = info.challenge!
      assert.equal(info.state.slice(0, 6), pending)
      for (const invalid of [
        address.replace(info.state, code()),
        address.replace('/desktop', '/other'),
        address + '&state=' + info.state,
      ]) {
        const res = await browserFetch(invalid)
        assert.equal(res.status, 400)
        await res.text()
      }
      const response = await browserFetch(address)
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('cache-control'), 'no-store')
    },
    new AbortController().signal,
    (s) => {
      pending = s
    },
  )
  assert.equal(createHash('sha256').update(result.verifier).digest('base64url'), challenge)
  assert.equal(result.code, new URL(address).searchParams.get('code'))
  await assert.rejects(browserFetch(address))
})
test('browser and desktop cancellation close the loopback listener without credentials', async () => {
  for (const manual of [true, false]) {
    const control = new AbortController()
    let link = ''
    await assert.rejects(
      desktopAuthorization(
        async (url) => {
          link = callback(url).link
          if (manual) control.abort()
          else await browserFetch(link.replace(/code=.*/, 'error=access_denied'))
        },
        control.signal,
        () => {},
      ),
      /cancelled/,
    )
    await assert.rejects(browserFetch(link))
  }
})
const host = 'https://desk.example',
  department = 'Support',
  grantId = id(),
  deviceId = code(),
  other = code()
const session = [id(), deviceId, code()].join('.')
const expires = Date.now() + 3600_000 * 12
const invite = 'beta.' + code()
const credentials = () => 'ad_' + grantId + '.' + code()
function details(workspace: string) {
  return {
    workspace,
    deviceId,
    email: 'agent@example.org',
    colleagues: ['peer@example.org'],
    permissions: workspace
      ? {
          roles: [workspace === 'alpha' ? 'Owner' : 'Agent'],
          desktop: true,
          directory: workspace === 'alpha',
          reports: false,
        }
      : undefined,
    expires,
    devices: [
      { id: deviceId, name: 'Mac', expires },
      { id: other, name: 'Linux', expires },
    ],
    organizations: [
      { workspace: 'alpha', name: 'Alpha', role: 'Owner' },
      { workspace: 'beta', name: 'Beta', role: 'Member' },
    ],
    grants:
      workspace === 'alpha' ? [{ id: grantId, host, departments: [department], role: 'Owner' }] : [],
    invitations: [{ id: invite, name: 'Beta', role: 'Agent' }],
  }
}
const open = async (url: string) => {
  await browserFetch(callback(url).link)
}
const connect = {
  type: 'connect' as const,
  accountId: 'live',
  department,
  grantId,
  sharing: { drafts: true, knowledge: false },
}
test('sign-in stores ciphertext, enforces scope, renews sync credentials and invalidates on organization change', async (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  let tokens = 0,
    revoked = ''
  const post = async (input: object) => {
    const a = input as Record<string, string>
    if (a.action === 'exchange') return { ...details(''), session }
    assert.equal(a.session, session)
    if (a.action === 'revoke') {
      revoked = a.id
      return { ok: true }
    }
    if (a.action === 'accept') {
      assert.equal(a.id, invite)
      return details('beta')
    }
    if (a.action === 'token') {
      assert.equal(a.id, grantId)
      assert.equal(a.workspace, 'alpha')
      return { token: credentials(), expires: Date.now() + (++tokens === 1 ? 15000 : 3600000) }
    }
    if (a.action === 'assign') {
      assert.equal(a.host, host)
      assert.deepEqual(a.departments, [department])
    }
    return details(a.workspace)
  }
  let c = new Organizations(db, cipher, open, post)
  const view = await c.run({ type: 'signIn' })
  assert.equal(view.signedIn, true)
  assert.equal(view.selected, undefined)
  assert.equal(JSON.stringify(view).includes(session), false)
  assert.equal(
    String(db.prepare('select cipher from organizationLogin').get()!.cipher).includes(session),
    false,
  )
  c = new Organizations(db, cipher, open, post)
  assert.deepEqual(c.privacy(), { locked: true, managed: true })
  assert.equal(c.view().signedIn, false)
  assert.deepEqual(await c.run({ type: 'signIn' }), view)
  await assert.rejects(c.run({ type: 'accept', id: 'https://invalid.example/invite#' + invite }))
  await assert.rejects(c.run({ type: 'switch', id: 'other' }))
  await c.run({ type: 'switch', id: 'alpha' })
  assert.equal(c.view().permissions?.desktop, true)
  assert.deepEqual(
    c.view().organizations.map((o) => o.colleagues),
    [['peer@example.org'], undefined],
  )
  let b!: Binding
  const account = () => ({
    id: 'live',
    host,
    department: '',
    attach: async (_: string, scope: Binding) => {
      b = scope
    },
  })
  await assert.rejects(c.run({ ...connect, sharing: undefined } as any, account))
  await assert.rejects(c.run({ ...connect, sharing: { drafts: true } } as any, account))
  await assert.rejects(c.run({ ...connect, department: 'Other' }, account))
  await assert.rejects(c.run(connect, () => ({ ...account(), host: 'https://other.example' })))
  await c.run({ type: 'assign', accountId: 'live', department }, account)
  await c.run(connect, account)
  const first = await c.credential(b, host, department)
  const [second, third] = await Promise.all([
    c.credential(b, host, department),
    c.credential(b, host, department),
  ])
  assert.equal(tokens, 2)
  assert.equal(second, third)
  assert.notEqual(first, second)
  await c.run({ type: 'revoke', id: other })
  assert.equal(revoked, other)
  await c.run({ type: 'accept', id: dashboard + '/invite#' + invite })
  assert.equal(c.view().selected, 'beta')
  await assert.rejects(c.run({ type: 'assign', accountId: 'live', department }, account))
  await c.run({ type: 'switch', id: 'alpha' })
  assert.equal(c.authorized(b, host, department), false)
  assert.equal((await c.run({ type: 'signOut' })).signedIn, false)
  assert.equal(revoked, deviceId)
  assert.deepEqual(c.privacy(), { locked: true, managed: true })
  assert.ok(db.prepare('select * from organizationLogin').get())
})
test('owner sign-in alone never enables sharing. Correct enrollment connects and logout disconnects.', async (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  let requests = 0
  const token = credentials()
  const c = new Organizations(db, cipher, open, async (input) => {
    const a = input as Record<string, string>
    if (a.action === 'exchange') return { ...details('alpha'), session }
    if (a.action === 'token') return { token, expires: Date.now() + 3600000 }
    return { ok: true }
  })
  await c.run({ type: 'signIn' })
  const trust = new Trust(db, cipher)
  const service = new Service(db, {
    ...cipher,
    trust,
    organizations: c,
    connect: () => ({
      testConnection: async () => {},
      list: async () => [],
      act: async () => {
        throw Error()
      },
    }),
    async generate() {
      throw Error()
    },
  })
  service.configure(
    { ...service.settings, provider: 'codex', host, key: 'fake', mode: 'liveagent', autoDraft: false },
    true,
  )
  const account = () => ({
    id: 'live',
    host,
    department,
    attach: (d: string, b: Binding) => service.connectOrganization(d, b),
  })
  t.mock.method(globalThis, 'fetch', async (address: string, init: RequestInit) => {
    requests++
    assert.equal(address, cloudSync + '/v1/drafts')
    assert.equal(new Headers(init.headers).get('authorization'), 'Bearer ' + token)
    assert.doesNotMatch(String(init.body), /connection-test/)
    return Response.json([])
  })
  await assert.rejects(c.run(connect, account), /Enroll/)
  assert.equal(requests, 0)
  const admin = createAdmin('alpha')
  const policy = await issuePolicy(admin, {
    modes: ['cloud'],
    providers: ['codex'],
    endpoints: [{ mode: 'cloud', url: cloudSync }],
    members: [
      { device: trust.keys.device, departments: [JSON.stringify(['liveagent', host, department])] },
    ],
  })
  await trust.install(admin.signingKey, policy)
  await c.run(connect, account)
  assert.equal(requests, 1)
  assert.equal((await service.snapshot()).team.url, cloudSync)
  assert.deepEqual((await service.snapshot()).team.sharing, connect.sharing)
  assert.throws(() => service.knowledgeAccess(false), /Knowledge sharing is off/)
  await assert.rejects(service.guidance('abc', true), /Knowledge sharing is off/)
  assert.throws(() => service.shareVectors(true), /Knowledge sharing is off/)
  assert.equal(requests, 1)
  await service.setTeam('', '', '')
  await c.run({ ...connect, sharing: { drafts: false, knowledge: false } }, account)
  assert.equal(requests, 1, 'chat-only connections must not read drafts or guides')
  await service.setTeam('', '', '')
  await c.run({ ...connect, sharing: { drafts: false, knowledge: true } }, account)
  assert.equal(requests, 2)
  assert.deepEqual((await service.snapshot()).team.sharing, { drafts: false, knowledge: true })
  assert.equal(service.knowledgeAccess(false).role, 'reader')

  assert.equal(
    cipher.decrypt(String(db.prepare('select cipher from team').get()!.cipher)).includes(token),
    false,
  )
  await c.run({ type: 'signOut' })
  service.dropExpiredOrganization()
  assert.equal((await service.snapshot()).team.url, '')
})
test('native HTTP requests omit credentials and a revoked session clears saved login', async (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const c = new Organizations(db, cipher, open)
  t.mock.method(globalThis, 'fetch', async (address: string, init: RequestInit) => {
    assert.equal(address, dashboard + '/api/desktop')
    assert.equal(init.redirect, 'error')
    assert.equal(init.credentials, 'omit')
    assert.equal(new Headers(init.headers).has('cookie'), false)
    const action = JSON.parse(String(init.body)).action
    if (action === 'exchange') return Response.json({ ...details('alpha'), session })
    return Response.json({}, { status: 401 })
  })
  await c.run({ type: 'signIn' })
  await assert.rejects(c.run({ type: 'refresh' }), /ended/)
  assert.equal(c.view().signedIn, false)
})

test('updated permissions and organization membership disable previously approved cloud bindings', async (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  let remaining = true
  t.mock.method(globalThis, 'fetch', async (_: string, init: RequestInit) => {
    const data = JSON.parse(String(init.body))
    if (data.action === 'exchange') return Response.json({ ...details('alpha'), session })
    if (!remaining && data.workspace === 'alpha') return Response.json({}, { status: 403 })
    if (!remaining)
      return Response.json({ ...details('beta'), organizations: details('beta').organizations.slice(1) })
    return Response.json({
      ...details('alpha'),
      permissions: { roles: ['Viewer'], desktop: false, directory: false, reports: false },
    })
  })
  const client = new Organizations(db, cipher, open)
  await client.run({ type: 'signIn' })
  let binding!: Binding
  const account = () => ({
    id: 'live',
    host,
    department,
    attach: async (_: string, b: Binding) => {
      binding = b
    },
  })
  await client.run(connect, account)
  assert.equal(client.authorized(binding, host, department), true)
  await client.run({ type: 'refresh' })
  assert.equal(client.authorized(binding, host, department), false)
  await assert.rejects(client.run(connect, account))
  remaining = false
  await assert.rejects(client.run({ type: 'refresh' }), /active organization membership/)
  assert.equal(client.privacy().locked, true)
  assert.equal(client.authorized(binding, host, department), false)
})

test('device approval binds the immutable workspace, host and department, including after policy rotation', async (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const client = new Organizations(db, cipher, open, async () => ({ ...details('alpha'), session }))
  await client.run({ type: 'signIn' })
  let binding!: Binding
  await client.run(connect, () => ({
    id: 'live',
    host,
    department,
    attach: async (_: string, b: Binding) => {
      binding = b
    },
  }))
  const trust = new Trust(db, cipher)
  const { Channel } = await import('../src/team/channel')
  const channel = new Channel(trust, { mode: 'cloud' }, 'liveagent', cloudSync, host, department, {
    binding,
    client,
  })
  const admin = createAdmin('alpha')
  const issue = (scope: string, prior?: string) =>
    issuePolicy(
      admin,
      {
        modes: ['cloud'],
        providers: ['codex'],
        endpoints: [{ mode: 'cloud', url: cloudSync }],
        members: [{ device: trust.keys.device, departments: [scope] }],
      },
      prior,
    )
  const initial = await issue(channel.scope)
  await trust.install(admin.signingKey, initial)
  assert.equal(channel.policy.company, 'alpha')
  assert.deepEqual(trust.status().approvedScopes, [channel.scope])
  const read = { op: 'read' as const, keys: [{ host, department, id: 'test', revision: 'one' }] }
  const unseen = async () => {
    throw Error('Unexpected shared request')
  }
  await assert.rejects(channel.exchange(read, unseen, true), /Knowledge sharing is off/)
  const guides = new Channel(trust, { mode: 'cloud' }, 'liveagent', cloudSync, host, department, {
    binding: { ...binding, sharing: { drafts: false, knowledge: true } },
    client,
  })
  await assert.rejects(guides.exchange(read, unseen), /Draft sharing is off/)
  assert.deepEqual(await guides.exchange(read, async () => [], true), [])

  const changed = await issue(JSON.stringify(['liveagent', host, 'other']), initial)
  await trust.install(admin.signingKey, changed)
  assert.throws(() => channel.policy, /approve/)
})

test('no tokens in renderer errors and no saved session after an invalid reply', async (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const client = new Organizations(db, cipher, open, async () => ({
    ...details('alpha'),
    session: session + '!',
  }))
  await assert.rejects(client.run({ type: 'signIn' }), { message: 'Invalid organization response.' })
  assert.equal(client.view().signedIn, false)
  assert.equal(db.prepare('select * from organizationLogin').get(), undefined)
})

test('personal stays local, cloud profiles require fresh interactive proof of the original Google subject', async (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  let secret = session
  let locks = 0
  const post = async (input: object) => {
    const a = input as Record<string, string>
    if (a.action === 'revoke') return { ok: true }
    if (a.action === 'list') return details(a.workspace)
    return { ...details('alpha'), session: secret }
  }
  const first = new Organizations(db, cipher, open, post)
  first.lock()
  assert.deepEqual(first.privacy(), { managed: false, locked: false })
  await first.run({ type: 'signIn' })
  first.onLock = () => {
    locks++
  }
  assert.deepEqual(first.privacy(), { managed: true, locked: false })
  const raw = cipher.decrypt(String(db.prepare('select cipher from organizationLogin').get()?.cipher))
  assert.equal(raw.includes(session), false)
  assert.equal(raw.includes('agent@example.org'), false)
  first.lock()
  assert.equal(locks, 1)
  assert.deepEqual(first.privacy(), { managed: true, locked: true })
  assert.equal(first.view().email, undefined)
  assert.deepEqual(first.view().organizations, [])
  const second = new Organizations(db, cipher, open, post)
  secret = [id(), deviceId, code()].join('.')
  await assert.rejects(second.run({ type: 'signIn' }), /original Google account/)
  assert.equal(second.privacy().locked, true)
  secret = [session.split('.')[0], deviceId, code()].join('.')
  await second.run({ type: 'signIn' })
  assert.equal(second.privacy().locked, false)
  const third = new Organizations(db, cipher, open, post)
  assert.equal(third.privacy().locked, true)
  await third.run({ type: 'signIn' })
  await third.run({ type: 'signOut' })
  const final = new Organizations(db, cipher, open, post)
  assert.deepEqual(final.privacy(), { managed: true, locked: true })
})

test('old cached credentials migrate to a lock marker and cannot unlock on restart', async (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec('create table organizationLogin(id integer primary key,cipher text not null)')
  const old = { ...details('alpha'), session, context: '0ca6c8c8-1433-4f99-9679-0bd4555f0331' }
  db.prepare('insert into organizationLogin values(1,?)').run(cipher.encrypt(JSON.stringify(old)))
  const login = new Organizations(db, cipher, open, async () => ({ ok: true }))
  assert.equal(login.privacy().locked, true)
  const raw = cipher.decrypt(String(db.prepare('select cipher from organizationLogin').get()?.cipher))
  assert.equal(raw.includes(session), false)
  assert.equal(login.view().signedIn, false)
})

test('session expiration locks an idle desktop even without polling', async (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const login = new Organizations(db, cipher, open, async () => {
    const inner = details('alpha')
    inner.expires = Date.now() + 80
    inner.devices[0].expires = inner.expires
    return { ...inner, session }
  })
  let locks = 0
  login.onLock = () => {
    locks++
  }
  await login.run({ type: 'signIn' })
  await new Promise((resolve) => setTimeout(resolve, 130))
  assert.equal(locks, 1)
  assert.equal(login.view().signedIn, false)
  assert.equal(login.privacy().locked, true)
})

test('locked relaunch does not open a project store and rejects snapshots and polls', async (t) => {
  const { Projects } = await import('../src/core/projects')
  const db = new DatabaseSync(':memory:')
  const account = new DatabaseSync(':memory:')
  t.after(() => {
    account.close()
    db.close()
  })
  const request = async () => ({ ...details('alpha'), session })
  const first = new Organizations(db, cipher, open, request)
  await first.run({ type: 'signIn' })
  db.exec('create table workspace(id integer primary key,data text)')
  db.prepare('insert into workspace values(1,?)').run(
    JSON.stringify({
      projectId: 'project',
      accountId: 'desk',
      projects: [{ id: 'project', name: 'Private project', accounts: [{ id: 'desk' }] }],
    }),
  )
  const organizations = new Organizations(db, cipher, open, request)
  let opens = 0
  const projects = new Projects(
    db,
    {
      ...cipher,
      organizations,
      connect: () => {
        throw Error('Unexpected')
      },
      generate: async () => {
        throw Error('Unexpected')
      },
    },
    () => {
      opens++
      return account
    },
  )
  assert.equal(opens, 0)
  await assert.rejects(projects.snapshot(), /Unlock/)
  await assert.rejects(projects.poll(''), /Unlock/)
  assert.throws(() => projects.resume(), /Unlock/)
  assert.equal(opens, 0)
  await organizations.run({ type: 'signIn' })
  projects.resume()
  assert.equal(opens, 1)
  assert.equal((await projects.snapshot()).projects[0].name, 'Private project')
  organizations.lock()
  await assert.rejects(projects.poll(''), /Unlock/)
})

test('an explicit authorized login choice takes precedence over the previous organization', async (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  let choice = 'alpha'
  const client = new Organizations(db, cipher, open, async (input) => {
    const a = input as Record<string, string>
    if (a.action === 'exchange') return { ...details(choice), session }
    assert.equal(a.action, 'list')
    return details(a.workspace)
  })
  await client.run({ type: 'signIn' })
  client.lock()
  choice = 'beta'
  assert.equal((await client.run({ type: 'signIn' })).selected, 'beta')
  client.lock()
  choice = ''
  assert.equal((await client.run({ type: 'signIn' })).selected, 'beta')
})
