// node --import tsx scripts/benchmark-index.mjs [tickets] [--short]
import { mkdtempSync, rmSync, statSync, statfsSync } from 'node:fs'
import { join } from 'node:path'
import { cpus, tmpdir } from 'node:os'
import { setImmediate as tick } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { make } from './search-fixture.mjs'
import { Service } from '../src/core/service.ts'
import { openEncrypted } from '../src/storage/local.ts'

const short = process.argv.includes('--short')
const n = Number(process.argv[2] || 100000)
assert(
  Number.isSafeInteger(n) && n >= 1000 && n <= (short ? 1000000 : 250000),
  'Use 1,000–250,000 records, or up to 1,000,000 with --short.',
)
const fs = statfsSync(tmpdir())
assert(
  fs.bavail * fs.bsize > n * (short ? 1800 : 8000) + 512 * 1024 * 1024,
  'Insufficient temporary disk space.',
)
const deps = {
  encrypt: (v) => Buffer.from(v).toString('base64'),
  decrypt: (v) => Buffer.from(v, 'base64').toString(),
}
const root = mkdtempSync(join(tmpdir(), 'b3-index-'))
const file = join(root, 'bench.sqlite')
const now = () => performance.now()
const result = { cpu: cpus()[0].model, node: process.version, n, short, queries: {} }
let db
try {
  db = openEncrypted(file, deps)
  new Service(db, deps)
  const add = db.prepare('insert into inbox values(?,?,?,?)')
  for (let start = 0; start < n; start += 2000) {
    db.exec('begin immediate')
    for (let i = start; i < Math.min(n, start + 2000); i++)
      add.run('demo', String(i), JSON.stringify(make(i, short)), i)
    db.exec('commit')
  }
  db.exec('pragma wal_checkpoint(truncate)')
  result.inboxBytes = statSync(file).size
  const start = now()
  const app = new Service(db, deps)
  result.loadMs = now() - start
  const count = db.prepare('select max(doc) as n from ticketDocuments')
  let done = 0
  const indexing = now()
  let lastProgress = indexing
  while (done < n) {
    await tick()
    const current = Number(count.get().n)
    if (current > done) lastProgress = now()
    if (now() - lastProgress > 15000) throw Error('Index stalled after ' + done + ' rows')
    done = current
  }
  result.backfillMs = now() - indexing
  db.exec('pragma wal_checkpoint(truncate)')
  result.indexBytes = statSync(file).size - result.inboxBytes
  for (const [query, step] of [
    ['account', 4],
    ['refund policy', 50],
    ['webhook timeout', 1000],
    ['case9281', -1],
    ['nonexistentphrase', 0],
  ]) {
    const times = []
    let hits
    for (let i = 0; i < 5; i++) {
      const t = now()
      const ids = app.searchTickets(query)
      times.push(now() - t)
      hits = new Set(ids)
      assert.equal(hits.size, ids.length)
      if (step > 0) {
        assert.equal(hits.size, Math.ceil(n / step))
        for (let id = 0; id < n; id += step) assert(hits.has(String(id)))
      } else assert.deepEqual(ids, step === -1 ? ['928'] : [])
    }
    result.queries[query] = {
      matches: hits.size,
      timesMs: times,
      medianMs: times.toSorted((a, b) => a - b)[2],
    }
  }
  result.processPeakKiB = process.resourceUsage().maxRSS
  console.log(JSON.stringify(result, null, 2))
} finally {
  db?.close()
  rmSync(root, { recursive: true, force: true })
}
