import { bundledCore, NumericIndex } from './numeric'
import { Matrix } from 'ml-matrix'
import { fit, type Fit } from './vectors'
export type Example = { id: string; subject: string; text: string; group: string }
export type Cluster = { label: string; ids: string[] }
import { topic } from './concepts'
const stop = new Set(
  'hello there thank thanks please from about what when your with this have that could would like need does want which will help they their some more where because should been trying support really just customer'.split(
    ' ',
  ),
)
const rustBatch = 4096
export function clusters(input: Example[], calculate: Fit = fit): Cluster[] {
  // Combine strong concepts and existing agent labels with latent semantic analysis of the remainder.
  const groups = new Map<string, Cluster>()
  const add = (label: string, id: string) => {
    const key = label.toLowerCase()
    if (!groups.has(key)) groups.set(key, { label, ids: [] })
    groups.get(key)!.ids.push(id)
  }
  const freq = new Map<string, number>(),
    other: { id: string; terms: Set<string> }[] = []
  for (const x of input) {
    const text = x.subject + ' ' + x.text
    const label = topic(x)
    if (label) {
      add(label, x.id)
      continue
    }
    const terms = new Set(
      (
        text
          .toLowerCase()
          .replace(/https?:\S+|\S+@\S+/g, '')
          .match(/\p{L}{4,}/gu) || []
      )
        .filter((w) => !stop.has(w))
        .slice(0, 70),
    )
    for (const w of terms) freq.set(w, (freq.get(w) || 0) + 1)
    other.push({ id: x.id, terms })
  }
  const vocab = [...freq]
    .filter(([, n]) => n >= 2 && (other.length < 6 || n < other.length * 0.75))
    .sort((a, b) => b[1] - a[1])
    .slice(0, 96)
  const pending = new Set(other.map((x) => x.id))
  if (vocab.length) {
    const matrix = new Matrix(
      other.map((x) => vocab.map(([w, n]) => (x.terms.has(w) ? 1 + Math.log(other.length / n) : 0))),
    )
    const k = Math.min(24, Math.max(3, Math.ceil(Math.sqrt(vocab.length) * 2)))
    const vectors = calculate('topics', matrix, k)
    const centers = assignCenters(vectors, vectors.length >= rustBatch ? bundledCore() : undefined)
    for (const c of centers) {
      if (c.rows.length < 2) continue
      const terms = vocab
        .map(([w, n]) => ({
          w,
          score: c.rows.filter((i) => other[i].terms.has(w)).length / Math.sqrt(n),
        }))
        .sort((a, b) => b.score - a.score)
        .slice(0, 3)
        .filter((t) => t.score > 0)
      const label = terms.map((t) => t.w).join(' · ')
      if (label)
        for (const i of c.rows) {
          add(label, other[i].id)
          pending.delete(other[i].id)
        }
    }
  }
  for (const id of pending) add('Ungrouped', id)
  return [...groups.values()].sort((a, b) => b.ids.length - a.ids.length)
}

export function assignCenters(vectors: number[][], core?: WebAssembly.Module) {
  const centers: { v: number[]; rows: number[] }[] = []
  if (core && vectors.length >= rustBatch && vectors.length * (vectors[0]?.length ?? 0) <= 8000000) {
    const labels = new NumericIndex(core).cluster(vectors)
    labels.forEach((id, i) => {
      if (id === 0) return
      if (id > centers.length) centers.push({ v: vectors[i], rows: [] })
      centers[id - 1].rows.push(i)
    })
    return centers
  }
  for (let i = 0; i < vectors.length; i++) {
    const v = vectors[i]
    if (Math.hypot(...v) < 0.8) continue
    let best = -1,
      score = 0.67
    for (let j = 0; j < centers.length; j++) {
      const n = v.reduce((s, x, k) => s + x * centers[j].v[k], 0)
      if (n > score) {
        best = j
        score = n
      }
    }
    if (best >= 0) centers[best].rows.push(i)
    else if (centers.length < 200) centers.push({ v, rows: [i] })
  }
  return centers
}
