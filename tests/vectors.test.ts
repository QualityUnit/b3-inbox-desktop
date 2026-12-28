import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { createAdmin, issuePolicy } from '../src/security'
import { Trust } from '../src/team/trust'
import { Channel } from '../src/team/channel'
import { Team } from '../src/team/client'
import { encode, decode, exchangeVectors } from '../src/team/vectors'
import { project, ordered } from '../src/knowledge/map'
import { reuse, corpusKey, type Blocks } from '../src/knowledge/vectors'
test('full vector batches fit sealed records and reject incomplete or malformed matrices', () => {
  const rows = Array.from({ length: 2000 }, () => Array.from({ length: 24 }, (_, i) => Number(i === 1)))
  const pages = encode({ map: rows, topics: rows })
  assert.equal(pages.length, 13)
  assert.ok(pages.every((p) => p.length < 50000))
  assert.deepEqual(decode(pages).topics, rows)
  assert.throws(() => decode(pages.slice(0, -1)))
  assert.throws(() => encode({ map: [[0.1]] }))
})
test('authorized cloud reader reuses publisher vectors without running SVD', async (t) => {
  const admin = createAdmin('demo')
  const host = 'https://desk.example',
    department = 'support',
    url = 'https://cloud.example'
  const scope = JSON.stringify(['liveagent', host, department])
  const devices = [0, 1].map(
    () => new Trust(new DatabaseSync(':memory:'), { encrypt: (s) => s, decrypt: (s) => s }),
  )
  const signed = await issuePolicy(admin, {
    allowExport: true,
    modes: ['cloud'],
    providers: ['codex'],
    endpoints: [{ mode: 'cloud', url }],
    validUntil: Date.now() + 3600000,
    members: devices.map((d, i) => ({
      device: d.keys.device,
      departments: [scope],
      access: {
        user: 'user' + i,
        company: 'reader',
        departments: [{ scope, role: i ? 'reader' : 'publisher' }],
      },
    })),
  })
  for (const d of devices) await d.install(admin.signingKey, signed)
  const [publisher, reader] = devices.map(
    (d) =>
      new Team(
        url,
        'token',
        host,
        department,
        new Channel(d, { mode: 'cloud' }, 'liveagent', url, host, department),
      ),
  )
  const corpus = ordered(
    ['Router offline', 'Router offline again', 'Card refund', 'Card refund now'].map((subject, i) => ({
      id: String(i),
      subject,
      text: '',
      group: '',
    })),
  )
  const key = await corpusKey(corpus, 'map')
  assert.notEqual(await corpusKey(corpus.slice(1), 'map'), key)
  const blocks: Blocks = {}
  const expected = project(corpus, reuse(blocks))
  const db = new Map()
  t.mock.method(globalThis, 'fetch', async (_: unknown, init: RequestInit) => {
    const raw = String(init.body)
    assert.ok(
      !raw.includes(key) &&
        !raw.includes('Router') &&
        !raw.includes('vectors/') &&
        !raw.includes(encode(blocks)[1]),
    )
    const op = JSON.parse(raw)
    if (op.op === 'read')
      return Response.json(op.keys.flatMap((k: { id: string }) => (db.has(k.id) ? [db.get(k.id)] : [])))
    assert.ok(op.body.startsWith('b3.'))
    const row = {
      ...op.key,
      version: 1,
      body: op.body,
      updated: Date.now(),
      state: 'draft',
      author: 'test',
    }
    db.set(row.id, row)
    return Response.json(row)
  })
  const on = () => true
  await assert.rejects(exchangeVectors(publisher, department, key, blocks, () => false))
  await assert.rejects(exchangeVectors(publisher, 'other', key, blocks, on))
  assert.equal((await exchangeVectors(publisher, department, key, undefined, on)).publish, true)
  await exchangeVectors(publisher, department, key, blocks, on)
  await assert.rejects(exchangeVectors(reader, department, key, blocks, on))
  const hit = await exchangeVectors(reader, department, key, undefined, on)
  assert.deepEqual(
    project(
      corpus,
      reuse(hit.blocks!, () => {
        throw Error('SVD repeated')
      }),
    ),
    expected,
  )
})
