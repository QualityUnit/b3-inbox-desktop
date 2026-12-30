import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { once } from 'node:events'
import { createBoardServer as server } from '../src/team/server'
const createBoardServer = (db: DatabaseSync, grants: Parameters<typeof server>[1]) =>
  server(db, grants, false)
import { Team } from '../src/team/client'
import { Service, type Dependencies } from '../src/core/service'
import type { Ticket } from '../src/types'
const host = 'https://desk.example'
const department = 'Support'
const token = (n: string) => n.repeat(32)
const ticket: Ticket = {
  id: 'ticket1',
  department,
  revision: 'r1',
  updatedAt: '2026-01-02',
  customer: 'private data',
  subject: 'Question',
  messages: [{ role: 'note', text: 'private note' }],
  source: 'liveagent',
}
test('two desktop clients reuse, edit and exclusively send an unsent reply', async (t) => {
  const db = new DatabaseSync(':memory:')
  const server = createBoardServer(
    db,
    ['a', 'b'].map((agent) => ({ agent, token: token(agent), host, departments: [department] })),
  )
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
    db.close()
  })
  const addr = server.address()
  if (typeof addr !== 'object' || !addr) throw Error()
  const url = 'http://127.0.0.1:' + addr.port
  let sends = 0,
    drafts = 0,
    fail = false
  const fake: Dependencies = {
    encrypt: (v) => v,
    decrypt: (v) => v,
    connect: () => ({
      async testConnection() {},
      async list() {
        return [{ ...ticket }]
      },
      async act() {
        sends++
        if (fail) throw Error('timeout')
      },
    }),
    async generate() {
      drafts++
      return { body: 'prepared', reason: 'private reason', needsInput: false, group: 'test' }
    },
  }
  async function client(name: string) {
    const s = new Service(new DatabaseSync(':memory:'), fake)
    s.configure(
      { ...s.settings, host, mode: 'gmail', provider: 'codex', liveWrites: true, key: 'test' },
      true,
    )
    await s.setTeam(url, department, token(name))
    await s.sync()
    await new Promise((resolve) => setTimeout(resolve, 30))
    return s
  }
  const a = await client('a'),
    b = await client('b')
  const get = async (s: Service) => (await s.snapshot()).items[0]
  assert.equal(drafts, 1)
  assert.equal((await get(b)).draft?.body, 'prepared')
  assert.equal((await get(b)).team?.author, 'a')
  assert.doesNotMatch(JSON.stringify(db.prepare('select * from drafts').all()), /private/)
  await a.edit(ticket.id, (await get(a)).version, 'updated')
  await assert.rejects(b.edit(ticket.id, (await get(b)).version, 'stale'), /changed/)
  await b.sync()
  assert.equal((await get(b)).draft?.body, 'updated')
  assert.equal((await get(b)).team?.version, (await get(a)).team?.version)
  const send = async (s: Service) =>
    s.act([{ id: ticket.id, version: (await get(s)).version, action: 'send' }], undefined, () => true)
  const results = await Promise.allSettled([send(a), send(b)])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal(sends, 1)
  assert.equal(db.prepare('select body from drafts').get()?.body, '')
  await b.sync()
  await a.sync()
  assert.equal((await get(a)).status, 'sent')
  assert.equal((await get(b)).status, 'sent')
  await assert.rejects(new Team(url, token('a'), host, 'Billing').test(), /denied/)
  await assert.rejects(new Team(url, token('x'), host, department).test(), /denied/)
  ticket.revision = 'r2'
  fail = true
  await a.sync()
  await new Promise((resolve) => setTimeout(resolve, 30))
  await assert.rejects(send(a), /Stopped/)
  await b.sync()
  assert.equal((await get(b)).status, 'uncertain')
  assert.equal((await get(b)).draft, undefined)
})
test('external answer invalidates a draft but a ticket falling outside a page does not', async (t) => {
  const db = new DatabaseSync(':memory:')
  const server = createBoardServer(db, [
    { agent: 'a', token: token('a'), host, departments: [department] },
  ])
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
    db.close()
  })
  const addr = server.address()
  if (typeof addr !== 'object' || !addr) throw Error()
  let available = true,
    current = true
  const s = new Service(new DatabaseSync(':memory:'), {
    encrypt: (v) => v,
    decrypt: (v) => v,
    connect: () => ({
      async testConnection() {},
      async isCurrent() {
        return current
      },
      async list() {
        return available ? [{ ...ticket }] : []
      },
      async act() {},
    }),
    async generate() {
      return { body: 'Unsent text', reason: 'local', needsInput: false, group: 'test' }
    },
  })
  s.configure({ ...s.settings, host, mode: 'liveagent', provider: 'codex', key: 'test' }, true)
  await s.setTeam('http://127.0.0.1:' + addr.port, department, token('a'))
  await s.sync()
  await new Promise((resolve) => setTimeout(resolve, 30))
  available = false
  await s.sync()
  assert.equal(db.prepare('select body from drafts').get()?.body, 'Unsent text')
  current = false
  await s.sync()
  assert.equal(db.prepare('select body from drafts').get()?.body, '')
  assert.equal((await s.snapshot()).items.length, 0)
})
test('personal drafting works before opt-in and after losing team access and disconnecting', async (t) => {
  const local = new DatabaseSync(':memory:')
  const remote = new DatabaseSync(':memory:')
  const server = createBoardServer(remote, [
    { agent: 'a', token: token('p'), host, departments: [department] },
  ])
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => {
    server.closeAllConnections()
    server.close()
    local.close()
    remote.close()
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw Error()
  const url = 'http://127.0.0.1:' + address.port
  let calls = 0
  server.on('request', () => {
    calls++
  })
  let generated = 0
  const deps: Dependencies = {
    encrypt: (v) => v,
    decrypt: (v) => v,
    connect: () => ({
      async testConnection() {},
      async list() {
        return [{ ...ticket, revision: 'personal' }]
      },
      async act() {},
    }),
    async generate() {
      return { body: 'Private ' + ++generated, reason: 'local', needsInput: false, group: 'test' }
    },
  }
  let s = new Service(local, deps)
  s.configure({ ...s.settings, host, mode: 'liveagent', provider: 'codex', key: 'test' }, true)
  await s.sync()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal((await s.snapshot()).items[0].draft?.body, 'Private 1')
  assert.equal(calls, 0)
  await s.setTeam(url, department, token('p'))
  assert.equal(remote.prepare('select body from drafts').get()?.body, 'Private 1')
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
  await s.sync()
  assert.ok((await s.snapshot()).team.error)
  await s.setTeam('', '', '')
  assert.equal((await s.snapshot()).items[0].draft, undefined)
  s = new Service(local, deps)
  await s.sync()
  await new Promise((resolve) => setImmediate(resolve))
  const state = await s.snapshot()
  assert.equal(state.team.url, '')
  assert.equal(state.items[0].draft?.body, 'Private 2')
  assert.equal(state.items[0].team, undefined)
})

test('switching away and back discards a late helpdesk result from the prior workspace session', async (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  let release!: () => void, started!: () => void
  const arrived = new Promise<void>((resolve) => {
    started = resolve
  })
  const pause = new Promise<void>((resolve) => {
    release = resolve
  })
  const s = new Service(db, {
    encrypt: (v) => v,
    decrypt: (v) => v,
    connect: () => ({
      async testConnection() {},
      async list() {
        started()
        await pause
        return [{ ...ticket }]
      },
      async act() {},
    }),
    async generate() {
      throw Error('No AI expected')
    },
  })
  s.configure(
    { ...s.settings, host, mode: 'liveagent', provider: 'codex', key: 'test', autoDraft: false },
    true,
  )
  const pending = s.sync()
  await arrived
  s.setActive(false)
  s.setActive(true)
  release()
  await pending
  assert.equal((await s.snapshot()).items.length, 0)
  await s.sync()
  assert.equal((await s.snapshot()).items.length, 1)
})
