// Synthetic data only. Compare the same tokenizer and the same projection, including bridge costs.
import assert from 'node:assert/strict'
import { compile } from './numeric-core.mjs'
import { Vectors } from '../src/knowledge/search.ts'
import { NumericIndex } from '../src/knowledge/numeric.ts'
import { assignCenters } from '../src/knowledge/topics.ts'

const bytes = compile()
const module = new WebAssembly.Module(bytes)
const count = Number(process.argv[2] || 50000)
assert(Number.isSafeInteger(count) && count >= 1000 && count <= 100000)
const topics = [
  'refund for invoice',
  'sign in password reset',
  'zmena faktúry',
  'account login',
  'guest post submission',
  'credit card receipt',
  'export customers',
  'monthly billing',
  'Výmena hesla',
  '営業日のお知らせ',
]
const docs = Array.from(
  { length: count },
  (_, i) =>
    'Ticket ' +
    i +
    ' ' +
    topics[i % topics.length] +
    ' question number ' +
    (i % 133) +
    ' ' +
    topics[((i * 53) % 997) % topics.length],
)
const queries = [
  'account',
  'refund',
  'invoice refund',
  'money back',
  'sign in',
  'faktúry',
  'výmena',
  'unknown',
  '営業日のお知らせ',
  'export customers',
  'question number 43',
  'ticket',
  '  ',
]
function timed(f) {
  const then = performance.now()
  const value = f()
  return [performance.now() - then, value]
}
function median(times) {
  return +times.sort((a, b) => a - b)[Math.floor(times.length / 2)].toFixed(2)
}
const engines = [undefined, module]
const times = [[], []]
const indexes = []
for (let round = 0; round < 6; round++) {
  for (const i of round % 2 ? [1, 0] : [0, 1]) {
    const [build, index] = timed(() => {
      const index = new Vectors(engines[i])
      docs.forEach((s, i) => index.add(i * 3 + 1, s))
      index.finish()
      return index
    })
    if (round) times[i].push(build)
    indexes[i] = index
  }
}
const search = indexes.map((index, i) => {
  const run = () => queries.map((q) => index.nearest(q))
  const hits = run()
  return { build: median(times[i]), query: median(Array.from({ length: 7 }, () => timed(run)[0])), hits }
})
for (const [i, hits] of search[0].hits.entries()) {
  const compared = search[1].hits[i]
  assert.equal(hits.length, compared.length)
  hits.forEach(({ id, score }, j) => {
    assert.equal(id, compared[j].id, queries[i] + ' at ' + j)
    assert(Math.abs(score - compared[j].score) < 1e-12)
  })
}
let seed = 71
const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296 - 0.5
const rows = docs.map((_, i) => {
  const v = Array.from({ length: 24 }, random)
  const norm = Math.hypot(...v)
  return v.map((w) => (i % 200 === 0 ? 0 : w / norm))
})
function assign(core) {
  const ids = rows.map(() => 0)
  assignCenters(rows, core).forEach(({ rows }, j) => rows.forEach((i) => (ids[i] = j + 1)))
  return ids
}
const rust = new NumericIndex(module)
assert.deepEqual(rust.cluster(rows), assign())
assert.deepEqual(assign(module), assign())
const cluster = [() => assign(), () => assign(module)].map((fn) =>
  median(Array.from({ length: 5 }, () => timed(fn)[0])),
)
console.log({
  count,
  queries: queries.length,
  matched: true,
  ms: ['TypeScript', 'Rust/Wasm'].map((runtime, i) => ({
    runtime,
    index: search[i].build,
    queries: search[i].query,
    assign: cluster[i],
  })),
})

// Exercise the application path, including SQLite FTS, per-hit reads, and reranking.
import { DatabaseSync } from 'node:sqlite'
import { GuideSearch } from '../src/knowledge/search.ts'
import { clusters } from '../src/knowledge/topics.ts'
const db = new DatabaseSync(':memory:')
db.exec(`CREATE VIRTUAL TABLE guides USING fts5(title, body, path, tokenize="porter unicode61");
CREATE TABLE sources(id text primary key, path text unique);
CREATE TABLE edits(id text primary key, version text);
BEGIN`)
const source = db.prepare('insert into sources values (?,?)')
const insert = db.prepare('insert into guides values (?,?,?)')
docs.forEach((text, i) => {
  const path = 'guides/' + i + '.md'
  source.run(String(i), path)
  insert.run(topics[i % topics.length], text, path)
})
db.exec('COMMIT')
const examples = docs
  .slice(0, 10000)
  .map((text, i) => ({
    id: String(i),
    subject: 'batch',
    group: '',
    text:
      ['alpine valley', 'southern coast', 'northern plateau', 'winter gardens'][i % 4] +
      ' ' +
      ['crimson', 'silver', 'orange'][i % 3],
  }))
const base64 = bytes.toString('base64')
const results = []
for (const runtime of ['TypeScript', 'Rust/Wasm']) {
  globalThis.B3_NUMERIC_MODULE = runtime === 'TypeScript' ? '' : base64
  const engine = new GuideSearch(db)
  const full = async () => Promise.all(queries.map((q) => engine.find(q, 'hybrid')))
  const matches = await full()
  const times = []
  for (let i = 0; i < 5; i++) {
    const start = performance.now()
    await full()
    times.push(performance.now() - start)
  }
  const groups = clusters(examples)
  const grouped = median(Array.from({ length: 5 }, () => timed(() => clusters(examples))[0]))
  results.push({ runtime, matches, groups, hybrid: median(times), grouped })
}
db.close()
assert.deepEqual(results[0].matches, results[1].matches)
assert.deepEqual(results[0].groups, results[1].groups)
console.log({
  guides: count,
  queries: queries.length,
  tickets: examples.length,
  matched: true,
  ms: results.map(({ runtime, hybrid, grouped }) => ({ runtime, hybrid, grouped })),
})
