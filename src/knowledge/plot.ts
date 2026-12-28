export type Point = { id: string; x: number; y: number; label: string }
export type XY = Pick<Point, 'x' | 'y'>
export function inside(p: XY, a: XY, b: XY) {
  return (
    p.x >= Math.min(a.x, b.x) &&
    p.x <= Math.max(a.x, b.x) &&
    p.y >= Math.min(a.y, b.y) &&
    p.y <= Math.max(a.y, b.y)
  )
}

// A fixed scale across the whole replay keeps areas comparable between frames.
export function bubbles(points: Point[], peak: number) {
  const groups = new Map<string, Point[]>()
  for (const p of points) {
    if (!groups.has(p.label)) groups.set(p.label, [])
    groups.get(p.label)!.push(p)
  }
  return groupBubbles(
    [...groups].map(([label, members]) => ({
      label,
      n: members.length,
      x: members.reduce((s, p) => s + p.x, 0) / members.length,
      y: members.reduce((s, p) => s + p.y, 0) / members.length,
    })),
    peak,
  )
}

export type CountedGroup = XY & { label: string; n: number }
export function groupBubbles(groups: CountedGroup[], peak: number) {
  const unit = Math.min(19, 104 / Math.sqrt(Math.max(1, peak)))
  const layout = groups
    .map((g) => ({ ...g, r: unit * Math.sqrt(g.n) }))
    .sort((a, b) => b.n - a.n || a.label.localeCompare(b.label))
  // Separate crowded centers with a spatial grid. Keep the true area of every bubble.
  for (let pass = 0; pass < 12; pass++) {
    const radius = Math.ceil((layout[0]?.r * 2 + 5) / 64) || 1
    const cells = new Map<number, typeof layout>()
    for (const p of layout) {
      const x = Math.floor(p.x / 64),
        y = Math.floor(p.y / 64)
      for (let i = x - radius; i <= x + radius; i++)
        for (let j = y - radius; j <= y + radius; j++) {
          for (const q of cells.get(i + 32 * j) || []) {
            const dx = p.x - q.x,
              dy = p.y - q.y,
              d = Math.hypot(dx, dy)
            const push = (p.r + q.r + 5 - d) / 2
            if (push <= 0) continue
            const sx = push * (d ? dx / d : 1),
              sy = push * (d ? dy / d : 0)
            p.x += sx
            p.y += sy
            q.x -= sx
            q.y -= sy
          }
        }
      const key = x + 32 * y
      if (!cells.has(key)) cells.set(key, [])
      cells.get(key)!.push(p)
    }
    for (const p of layout) {
      p.x = Math.max(p.r + 3, Math.min(597 - p.r, p.x))
      p.y = Math.max(p.r + 3, Math.min(377 - p.r, p.y))
    }
  }
  return layout
}
