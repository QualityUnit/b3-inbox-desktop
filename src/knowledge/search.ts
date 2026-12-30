import { bundledCore, NumericIndex } from './numeric'
import type { DatabaseSync } from 'node:sqlite'
import { conceptLabels } from './concepts'

export type SearchMode = 'hybrid' | 'vector' | 'syntax'
export type GuideHit = { id: string; path: string; edited: boolean; excerpt: string }

const words = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? []
const stop = new Set('a an the and or to of in is how can i do my for with on this are it'.split(' '))
function features(text: string) {
  const values = new Map<string, number>()
  for (const word of words(text)) if (!stop.has(word)) values.set(word, (values.get(word) ?? 0) + 1)
  for (const [key, n] of values) values.set(key, 1 + Math.log(n))
  for (const label of conceptLabels(text)) values.set('#' + label, 4)
  return values
}

// Sparse, concept-enriched TF-IDF. Store postings only in this account's memory.
export class Vectors {
  private native?: NumericIndex
  constructor(core?: WebAssembly.Module) {
    if (core) this.native = new NumericIndex(core)
  }
  postings = new Map<string, number[]>()
  norms = new Map<number, number>()
  add(id: number, text: string) {
    if (this.native) return this.native.add(id, features(text))
    this.norms.set(id, 0)
    for (const [term, weight] of features(text)) {
      let list = this.postings.get(term)
      if (!list) this.postings.set(term, (list = []))
      list.push(id, weight)
    }
  }
  idf(list: number[]) {
    return 1 + Math.log((1 + this.norms.size) / (1 + list.length / 2))
  }
  finish() {
    if (this.native) return this.native.finish()
    for (const list of this.postings.values()) {
      const scale = this.idf(list)
      for (let i = 0; i < list.length; i += 2) {
        list[i + 1] *= scale
        this.norms.set(list[i], this.norms.get(list[i])! + list[i + 1] ** 2)
      }
    }
  }
  nearest(query: string) {
    if (this.native) return this.native.nearest(features(query))
    const scores = new Map<number, number>()
    let norm = 0
    for (const [term, weight] of features(query)) {
      const list = this.postings.get(term)
      if (!list) continue
      const w = weight * this.idf(list)
      norm += w * w
      for (let i = 0; i < list.length; i += 2)
        scores.set(list[i], (scores.get(list[i]) ?? 0) + w * list[i + 1])
    }
    return [...scores]
      .map(([id, dot]) => ({ id, score: dot / Math.sqrt(norm * this.norms.get(id)!) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 300)
  }
}

export class GuideSearch {
  private vectors?: Promise<Vectors>
  private generation = 0
  constructor(private db: DatabaseSync) {}
  clear() {
    this.generation++
    this.vectors = undefined
  }
  private async build(generation: number) {
    const vectors = new Vectors(bundledCore())
    const batch = this.db.prepare(
      'select rowid,title,body,path from guides where rowid>? order by rowid limit 96',
    )
    let cursor = 0
    while (generation === this.generation) {
      const rows = batch.all(cursor)
      if (!rows.length) break
      for (const row of rows) {
        cursor = Number(row.rowid)
        vectors.add(cursor, [row.title, row.path, row.body].join(' '))
      }
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
    if (generation === this.generation) vectors.finish()
    return vectors
  }
  async find(query: string, mode: SearchMode) {
    const hits = await this.ranked(query, mode, false)
    return hits.map(({ id, path, edited, excerpt }) => ({ id, path, edited, excerpt }))
  }
  async passages(query: string, mode: SearchMode, allowed: (path: string) => boolean) {
    const hits = await this.ranked(query, mode, true)
    return hits
      .filter((h) => allowed(h.path))
      .slice(0, 12)
      .map(({ title, text, path }) => ({ title, text, path }))
  }
  private async ranked(query: string, mode: SearchMode, chunks: boolean) {
    const generation = this.generation
    const terms = [...new Set(words(query))].slice(0, 32)
    const syntax = mode === 'syntax'
    const candidates = new Map<number, number>()
    const add = (id: number, value: number) => candidates.set(id, (candidates.get(id) ?? 0) + value)
    if (mode !== 'syntax') {
      const vectors = await (this.vectors ??= this.build(generation))
      if (generation !== this.generation) return []
      vectors.nearest(query).forEach(({ id, score }, i) => add(id, 20 / (20 + i) + score))
    }
    if (mode !== 'vector' && (syntax || terms.length)) {
      const expr = syntax ? query : terms.map((t) => '"' + t + '"').join(' OR ')
      try {
        const rows = this.db
          .prepare('select rowid from guides where guides match ? order by bm25(guides,5,1,3) limit 300')
          .all(expr)
        rows.forEach((row, i) => add(Number(row.rowid), 20 / (20 + i)))
      } catch (error) {
        if (!syntax) throw error
        throw Error('Check quotes and operators. Try "reset password" OR login*')
      }
    }
    const read = this.db.prepare(
      'select guides.path,title,guides.body,sources.id,version from guides join sources on sources.path=guides.path left join edits on edits.id=sources.id where guides.rowid=?',
    )
    const hits = new Map<string, GuideHit & { score: number; title: string; text: string }>()
    const phrase = query.toLowerCase().replaceAll('"', '')
    for (const [key, base] of candidates) {
      const row = read.get(key)
      if (!row) continue
      const id = String(row.id),
        path = String(row.path),
        body = String(row.body).replace(/\s+/g, ' ')
      const lower = body.toLowerCase(),
        heading = (path + ' ' + row.title).toLowerCase()
      const positions = terms.map((t) => lower.indexOf(t)).filter((n) => n >= 0)
      const exact = lower.indexOf(phrase)
      const score =
        base +
        (heading.includes(phrase) ? 1 : 0) +
        (exact >= 0 ? 0.6 : 0) +
        (0.4 * positions.length) / Math.max(1, terms.length)
      const hitKey = chunks ? String(key) : id
      if ((hits.get(hitKey)?.score ?? -1) >= score) continue
      const start = Math.max(
        0,
        (exact >= 0 ? exact : positions.length ? Math.min(...positions) : 0) - 42,
      )
      const excerpt =
        (start ? '…' : '') + body.slice(start, start + 155) + (body.length > start + 155 ? '…' : '')
      hits.set(hitKey, {
        id,
        path,
        edited: !!row.version,
        excerpt,
        score,
        title: String(row.title),
        text: String(row.body),
      })
    }
    return [...hits.values()].sort((a, b) => b.score - a.score).map(({ score, ...hit }) => hit)
  }
}
