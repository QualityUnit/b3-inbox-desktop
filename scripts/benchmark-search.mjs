// Run from the desktop repo: node --expose-gc --import tsx scripts/benchmark-search.mjs [tickets] [rounds] [--compact-only]
// Synthetic read benchmark only. No account data or network access.
import { mkdtempSync, rmSync, readFileSync, readdirSync, statSync } from 'node:fs'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { execFileSync } from 'node:child_process'
import { tmpdir, cpus } from 'node:os'
import { join } from 'node:path'
import { randomBytes, createHash } from 'node:crypto'
import { transformSync } from 'esbuild'
import { openPlain, openEncrypted } from '../src/storage/local.ts'
import { Payloads, plainAccounts } from '../src/storage/payloads.ts'
import assert from 'node:assert/strict'
import { make } from './search-fixture.mjs'

const compact = process.argv.includes('--compact-only')
const n = Number(process.argv[2] || 100000),
  rounds = Number(process.argv[3] || 3)
assert(Number.isSafeInteger(n) && n >= 1000 && n <= 250000 && Number.isSafeInteger(rounds) && rounds > 0)
const rg = execFileSync('rg', ['--version'], { encoding: 'utf8' }).split('\n')[0]
const source = readFileSync('src/ui/main.tsx', 'utf8')
const matcher = source
  .match(/const ticketText = new WeakMap[\s\S]*?\n}\nfunction Preferences/)[0]
  .split('function Preferences')[0]
const match = new Function(transformSync(matcher, { loader: 'ts' }).code + ';return matchesTicket')()
const root = mkdtempSync(join(tmpdir(), 'b3-bench-'))
const queries = ['account', 'refund policy', 'webhook timeout', 'case9281', 'nonexistentphrase']
const expected = queries.map(() => [])
const result = {
  cpu: cpus()[0].model,
  node: process.version,
  rg,
  n,
  rounds,
  queries,
  bytes: 0,
  methods: {},
  compact,
}
const timer = (fn) => {
  const start = performance.now()
  const value = fn()
  return [performance.now() - start, value]
}
const log = (...args) => console.error(...args)
const signature = (ids) => createHash('sha256').update(ids.sort().join(',')).digest('hex')
const verify = (ids, j) => assert.equal(signature(ids), expected[j], queries[j])
const collect = (fn) => {
  const samples = queries.map(() => [])
  for (let r = 0; r < rounds; r++)
    for (let k = 0; k < queries.length; k++) {
      const j = (k + r) % queries.length
      const [ms, ids] = timer(() => fn(queries[j]))
      verify(ids, j)
      samples[j].push(ms)
    }
  return samples
}
// Stand-in for OS key wrapping in this isolated disposable profile.
const keys = new Map()
const security = {
  encrypt(s) {
    const id = randomBytes(16).toString('hex')
    keys.set(id, s)
    return id
  },
  decrypt(k) {
    return keys.get(k)
  },
}
function run(encrypted) {
  const prefix = encrypted ? 'protected' : 'plain'
  const location = join(root, prefix + '.sqlite')
  const db = encrypted ? openEncrypted(location, security) : openPlain(location)
  if (!encrypted) plainAccounts.add(db)
  db.exec(
    'pragma journal_mode=WAL;create table inbox(scope text,id text,data text,version integer,primary key(scope,id));create table sources(original text);create table edits(body text)',
  )
  const payloads = new Payloads(db)
  const insert = db.prepare('insert into inbox values(?,?,?,?)')
  db.exec('begin')
  for (let i = 0; i < n; i++) {
    const t = make(i),
      raw = JSON.stringify(t)
    if (!encrypted) {
      result.bytes += Buffer.byteLength(raw)
      queries.forEach((q, j) => {
        if (raw.includes(q)) expected[j].push(t.id)
      })
    }
    insert.run('demo', t.id, raw, i)
  }
  db.exec('commit')
  if (!encrypted) {
    result.counts = expected.map((x) => x.length)
    expected.forEach((ids, j) => (expected[j] = signature(ids)))
  }
  log(prefix, 'generated')
  const sql = db.prepare("select id from inbox where scope='demo' and instr(data,?)>0")
  if (!compact) result.methods[prefix + 'Scan'] = collect((q) => sql.all(q).map((row) => row.id))
  // Prototype full-text index, populated from the fields used by the desktop matcher.
  const dbBytes = () =>
    [location, location + '-wal'].reduce(
      (s, p) => s + (statSync(p, { throwIfNoEntry: false })?.size || 0),
      0,
    )
  db.exec('pragma wal_checkpoint(truncate)')
  const before = dbBytes()
  const [build] = timer(() => {
    db.exec(
      compact
        ? "create virtual table ticketSearch using fts5(body,content='');begin"
        : 'create virtual table ticketSearch using fts5(body);begin',
    )
    const add = db.prepare('insert into ticketSearch(rowid,body) values(?,?)')
    for (const { id, data } of db.prepare('select id,data from inbox').all()) {
      const t = JSON.parse(data)
      add.run(
        Number(id),
        [
          t.customer,
          t.subject,
          t.id,
          t.draft.group,
          t.draft.body,
          ...t.messages.map((m) => m.text),
        ].join(' '),
      )
    }
    db.exec(
      "commit;insert into ticketSearch(ticketSearch) values('optimize');pragma wal_checkpoint(truncate)",
    )
  })
  result[prefix + 'Index'] = { buildMs: build, extraBytes: dbBytes() - before }
  const lookup = db.prepare('select rowid as id from ticketSearch where ticketSearch match ?')
  result.methods[prefix + 'FTS'] = collect((q) => lookup.all('"' + q + '"').map((row) => String(row.id)))
  log(prefix, 'indexed', result[prefix + 'Index'])
  if (compact) {
    const rank = db.prepare(
      'select rowid as id from ticketSearch where ticketSearch match ? order by rank limit 10',
    )
    const get = db.prepare('select data from inbox where scope=? and id=?')
    result[prefix + 'Ranked'] = queries.map((q, j) =>
      Array.from({ length: rounds }, () => {
        const [ms, tickets] = timer(() =>
          rank.all('"' + q + '"').map((row) => JSON.parse(get.get('demo', String(row.id)).data)),
        )
        assert.equal(tickets.length, Math.min(result.counts[j], 10))
        assert(tickets.every((t) => match(t, q)))
        return ms
      }),
    )
    db.close()
    return
  }
  db.exec('drop table ticketSearch')
  const load = () => {
    const items = new Map()
    for (const row of db.prepare('select data from inbox where scope=? order by rowid').all('demo')) {
      const t = JSON.parse(payloads.read(row.data))
      items.set(t.id, t)
    }
    return [...items.values()]
  }
  function recordLoad(name) {
    const times = []
    for (let r = 0; r < rounds; r++) {
      global.gc?.()
      const [ms, items] = timer(load)
      times.push(ms)
      assert.equal(items.length, n)
      if (r === 0) {
        const find = (q) => items.filter((t) => match(t, q)).map((t) => t.id)
        const [first, ids] = timer(() => find(queries[0]))
        verify(ids, 0)
        result[name + 'First'] = first
        result.methods[name + 'Cached'] = collect(find)
      }
    }
    result[name + 'Load'] = times
    log(name, 'loaded', times)
  }
  recordLoad(prefix + 'SQL')
  // Skip durability barriers only when generating disposable fixture files. Restore before reads.
  const sync = fs.fsyncSync
  try {
    fs.fsyncSync = () => {}
    syncBuiltinESMExports()
    payloads.migrate('files')
  } finally {
    fs.fsyncSync = sync
    syncBuiltinESMExports()
  }
  log(prefix, 'files created')
  recordLoad(prefix + 'Files')
  if (!encrypted) {
    const map = new Map(
      db
        .prepare('select id,data from inbox')
        .all()
        .map((row) => [row.data, row.id]),
    )
    assert.equal(readdirSync(payloads.folder).length, n)
    result.methods.ripgrep = collect((q) => {
      let output
      try {
        output = execFileSync('rg', ['--no-config', '--no-ignore', '-F', '-l', '--', q, '.'], {
          cwd: payloads.folder,
          encoding: 'utf8',
          maxBuffer: 64000000,
        })
      } catch (e) {
        if (e.status === 1) return []
        throw e
      }
      return output
        .trim()
        .split('\n')
        .map((file) => map.get(file.slice(2)))
    })
  }
  db.close()
  log(prefix, 'done')
}
try {
  run(false)
  global.gc?.()
  run(true)
  console.log(JSON.stringify(result, null, 2))
} finally {
  rmSync(root, { recursive: true, force: true })
}
