import type { Report } from './timeline'
import { project } from './map'
import type { Example } from './topics'

export function prepareOverlap({ frames, guides }: Report) {
  const docs = new Map<string, Example>()
  const votes = new Map<string, Map<string, number>>()
  for (const entry of frames.at(-1)?.entries || [])
    if (entry.group)
      for (const id of entry.refs) {
        if (!votes.has(id)) votes.set(id, new Map())
        const counts = votes.get(id)!
        counts.set(entry.group, (counts.get(entry.group) || 0) + 1)
      }
  for (const g of guides) {
    const best = [...(votes.get(g.id) || [])].sort((a, b) => b[1] - a[1])[0]
    docs.set(g.id, { ...g, subject: '', group: g.group || best?.[0] || '' })
  }
  const seen = new Map<string, string>()
  const indices = frames.map(() => [] as string[])
  // Keep whole recent frames. Fit once so every unchanged version has a fixed position.
  let start = frames.length
  for (let i = frames.length - 1; i >= 0; i--) {
    const entries = frames[i].entries
    const keys = entries.map((e) => JSON.stringify([e.id, e.group, e.text]))
    if (docs.size + keys.filter((k) => !seen.has(k)).length > 2000) break
    start = i
    indices[i] = keys.map((k, j) => {
      if (!seen.has(k)) {
        const id = 't' + seen.size
        seen.set(k, id)
        docs.set(id, { ...entries[j], id })
      }
      return seen.get(k)!
    })
  }
  return {
    docs: [...docs.values()],
    finish: (positions: ReturnType<typeof project>) => {
      const points = new Map(positions.map((p) => [p.id, p]))
      const anonymous = new Map<string, string>()
      for (const p of points.values()) {
        if (!/^[a-p]{12}( · [a-p]{12})*$/.test(p.label)) continue
        if (!anonymous.has(p.label)) anonymous.set(p.label, 'Related terms ' + (anonymous.size + 1))
        p.label = anonymous.get(p.label)!
      }
      const guidePoints = guides.map((g) => ({ ...points.get(g.id)!, path: g.subject }))
      return {
        guides: guidePoints,
        frames: frames.slice(start).map((f, i) => ({
          at: f.at,
          tickets: f.entries.map((e, j) => ({
            ...points.get(indices[start + i][j])!,
            id: e.id,
            matched: e.refs.some((r) => points.has(r)),
            refs: e.refs,
          })),
        })),
      }
    },
  }
}
export function overlap(report: Report) {
  const prepared = prepareOverlap(report)
  return prepared.finish(project(prepared.docs))
}
