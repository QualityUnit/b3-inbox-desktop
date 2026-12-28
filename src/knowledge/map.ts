import { Matrix } from 'ml-matrix'
import { fit, type Fit } from './vectors'
import { clusters, type Example } from './topics'

import type { Point } from './plot'
// Fit a small local latent semantic model, including tickets already classified by the agent.
function embed(input: Example[], calculate: Fit) {
  const counts = new Map<string, number>()
  const docs = input.map((t) => {
    const words = new Set(
      (
        (t.subject + ' ' + t.text)
          .toLowerCase()
          .replace(/https?:\S+|\S+@\S+/g, '')
          .match(/\p{L}{3,}/gu) || []
      ).slice(0, 100),
    )
    for (const w of words) counts.set(w, (counts.get(w) || 0) + 1)
    return words
  })
  const vocab = [...counts]
    .filter(([, n]) => n >= 2 && n < input.length * 0.85)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 96)
  if (!vocab.length) return docs.map(() => [] as number[])
  return calculate(
    'map',
    new Matrix(
      docs.map((words) => vocab.map(([w, n]) => (words.has(w) ? Math.log(input.length / n) : 0))),
    ),
    24,
  )
}

export function ordered(input: Example[]) {
  return [...input].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}
export function project(input: Example[], calculate: Fit = fit): Point[] {
  if (!input.length) return []
  const order = ordered(input)
  const labels = new Map<string, string>()
  for (const group of clusters(order, calculate)) for (const id of group.ids) labels.set(id, group.label)
  const vectors = embed(order, calculate)
  const topics = order.map((t) => labels.get(t.id)!)
  // Bound projection cost by comparing to at most 32 diverse landmarks instead of all pairs.
  const nearest = order.map(() => Infinity),
    distances: number[][] = [],
    anchors: number[] = []
  let next = 0
  while (anchors.length < Math.min(32, order.length)) {
    const anchor = next
    anchors.push(anchor)
    const row = vectors.map((v, i) => {
      const cos = v.reduce((s, x, j) => s + x * (vectors[anchor][j] ?? 0), 0)
      const same = topics[i] === topics[anchor] && topics[i] !== 'Ungrouped'
      const d =
        i === anchor
          ? 0
          : Math.sqrt(
              Math.max(
                0,
                1 -
                  (same ? 0.76 : 0) -
                  cos * (topics[i] === 'Ungrouped' && topics[anchor] === 'Ungrouped' ? 1 : 0.24),
              ),
            )
      nearest[i] = Math.min(nearest[i], d)
      return d
    })
    distances.push(row)
    next = nearest.reduce((best, d, i) => (d > nearest[best] ? i : best), 0)
    if (nearest[next] < 0.001) break
  }
  const coords = order.map((_, i) => ({ x: Math.cos(i * 2.4) * 0.5, y: Math.sin(i * 2.4) * 0.5 }))
  // Iterative distance fitting. Place landmarks first, then interpolate each remaining ticket.
  const fit = (i: number, steps: number) => {
    const p = coords[i]
    for (let step = 0; step < steps; step++) {
      let sx = 0,
        sy = 0
      for (let j = 0; j < anchors.length; j++) {
        const q = coords[anchors[j]],
          dx = p.x - q.x,
          dy = p.y - q.y
        const force = distances[j][i] / (Math.hypot(dx, dy) || 1) - 1
        sx += dx * force
        sy += dy * force
      }
      p.x += (0.85 * sx) / anchors.length
      p.y += (0.85 * sy) / anchors.length
    }
  }
  for (let step = 0; step < 45; step++) for (const i of anchors) fit(i, 1)
  const fixed = new Set(anchors)
  coords.forEach((_, i) => {
    if (!fixed.has(i)) fit(i, 18)
  })
  // Pull related tickets towards their topic without treating unknowns as one topic.
  const centroids = new Map<string, { x: number; y: number; n: number }>()
  coords.forEach((p, i) => {
    const label = topics[i]
    if (label === 'Ungrouped') return
    const c = centroids.get(label) ?? { x: 0, y: 0, n: 0 }
    c.x += p.x
    c.y += p.y
    c.n++
    centroids.set(label, c)
  })
  coords.forEach((p, i) => {
    const c = centroids.get(topics[i])
    if (!c) return
    p.x = 0.4 * p.x + (0.6 * c.x) / c.n
    p.y = 0.4 * p.y + (0.6 * c.y) / c.n
  })
  const scale = (k: 'x' | 'y', size: number) => {
    const a = coords.map((p) => p[k]),
      lo = Math.min(...a),
      hi = Math.max(...a)
    return (v: number) => size / 2 + ((v - (lo + hi) / 2) * (size - 64)) / Math.max(1, hi - lo)
  }
  const x = scale('x', 600),
    y = scale('y', 380)
  // Allocate a distinct hit target even for identical questions.
  const used = new Set<number>(),
    stride = order.length > 900 ? 8 : order.length > 320 ? 12 : 16
  return order.map(({ id }, i) => {
    const a = x(coords[i].x),
      b = y(coords[i].y)
    for (let n = 0; n < 6000; n++) {
      const r = stride * Math.sqrt(n) * 0.64
      const px = Math.round((a + r * Math.cos(n * 2.4)) / stride) * stride,
        py = Math.round((b + r * Math.sin(n * 2.4)) / stride) * stride
      if (px < 8 || px > 592 || py < 8 || py > 372 || used.has(py * 600 + px)) continue
      used.add(py * 600 + px)
      return { id, label: topics[i], x: px, y: py }
    }
    for (let py = stride; py <= 372; py += stride)
      for (let px = stride; px <= 592; px += stride) {
        if (!used.has(py * 600 + px)) {
          used.add(py * 600 + px)
          return { id, label: topics[i], x: px, y: py }
        }
      }
    throw Error('Map capacity exceeded')
  })
}
