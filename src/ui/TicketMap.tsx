import { analyze, type Sharing } from './analysisWorker'
import { Bubbles } from './Bubbles'
import { useEffect, useMemo, useState, type PointerEvent } from 'react'
import { inside, type Point, type XY } from '../knowledge/plot'
import type { Item } from '../types'

const colors = ['#06786a', '#7060c0', '#bc601b', '#287bb9', '#bb4770', '#698531', '#995030', '#416289']
export function TicketMap({
  scope,
  items,
  select,
}: {
  scope?: Sharing
  items: Item[]
  select: (rows: Item[]) => void
}) {
  const [source, status] = useState('')
  const [compact, compactView] = useState(items.length > 100)
  const [points, setPoints] = useState<Point[]>()
  const [failed, fail] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const [picked, pick] = useState(new Set<string>())
  const [hover, inspect] = useState('')
  const [box, drag] = useState<{ a: XY; b: XY }>()
  const rows = useMemo(() => new Map(items.map((t) => [t.id, t])), [items])
  useEffect(() => {
    if (!items.length) return
    return analyze(
      {
        mapMode: true,
        items: items.map((t) => ({
          id: t.id,
          subject: t.subject.slice(0, 300),
          text: t.messages.findLast((m) => m.role === 'customer')?.text.slice(0, 700) || '',
          group: t.draft?.group || '',
        })),
      },
      scope,
      setPoints,
      () => fail(true),
      status,
    )
  }, [items])
  const topics = useMemo(() => {
    const grouped = new Map<string, string[]>()
    for (const p of points || []) {
      if (!grouped.has(p.label)) grouped.set(p.label, [])
      grouped.get(p.label)!.push(p.id)
    }
    return new Map(
      [...grouped]
        .sort((a, b) => b[1].length - a[1].length)
        .map(([name, ids], i) => [
          name,
          { ids, color: name === 'Ungrouped' ? '#707883' : colors[i % colors.length] },
        ]),
    )
  }, [points])
  const size = items.length > 900 ? 3.5 : items.length > 320 ? 5 : 7
  const selected = useMemo(() => items.filter((t) => picked.has(t.id)), [items, picked])
  const dots = useMemo(
    () =>
      points?.map((p) => (
        <circle
          key={p.id}
          cx={p.x}
          cy={p.y}
          r={size}
          fill={topics.get(p.label)!.color}
          stroke={picked.has(p.id) ? '#112f32' : 'white'}
          strokeWidth={picked.has(p.id) ? 2 : 1}
          opacity={picked.size && !picked.has(p.id) ? 0.26 : 1}
          onPointerEnter={() => inspect(p.id)}
          onPointerLeave={() => inspect('')}
        >
          <title>
            {p.label} · {rows.get(p.id)?.subject}
          </title>
        </circle>
      )),
    [points, topics, size, picked, rows],
  )
  if (!items.length) return <p>No editable drafts in this department yet.</p>
  if (!points)
    return (
      <p>
        {failed
          ? 'Unable to build the map. Close and reopen trends to retry.'
          : 'Mapping drafts locally…'}
      </p>
    )
  const toggle = (id: string) => {
    const copy = new Set(picked)
    if (!copy.delete(id)) copy.add(id)
    pick(copy)
  }
  const position = (e: PointerEvent<SVGSVGElement>) =>
    new DOMPoint(e.clientX, e.clientY).matrixTransform(e.currentTarget.getScreenCTM()!.inverse())
  const under = rows.get(hover)

  return (
    <div className="ticket-map">
      {source && <small>{source}</small>}
      <div className="line">
        <p>
          {points.length} drafts ·{' '}
          {compact ? 'Pick a bubble to select a topic.' : 'Drag a box, click dots or choose a topic.'}
        </p>
        <button aria-pressed={compact} onClick={() => compactView(!compact)}>
          {compact ? 'Show tickets' : 'Show clusters'}
        </button>
        <button onClick={() => pick(new Set())} disabled={!picked.size}>
          Clear
        </button>
      </div>
      <div className="atlas">
        <div>
          {compact ? (
            <Bubbles
              points={points}
              peak={points.length}
              color={(l) => topics.get(l)!.color}
              active={(l) => !picked.size || topics.get(l)!.ids.some((id) => picked.has(id))}
              choose={(l) => pick(new Set(topics.get(l)!.ids))}
            />
          ) : (
            <svg
              viewBox="0 0 600 380"
              aria-label="Ticket similarity scatter plot"
              role="img"
              onPointerDown={(e) => {
                if (e.button !== 0 || !e.isPrimary) return
                const a = position(e)
                e.currentTarget.setPointerCapture(e.pointerId)
                drag({ a, b: a })
              }}
              onPointerMove={(e) => {
                if (box && e.isPrimary) drag({ ...box, b: position(e) })
              }}
              onPointerCancel={() => drag(undefined)}
              onPointerUp={(e) => {
                if (!box || !e.isPrimary) return
                const b = position(e),
                  a = box.a
                drag(undefined)
                if (Math.hypot(a.x - b.x, a.y - b.y) < 4) {
                  const point = points.find((p) => Math.hypot(p.x - a.x, p.y - a.y) <= size + 1)
                  if (point) toggle(point.id)
                  return
                }
                const next = new Set(e.shiftKey ? picked : [])
                for (const p of points) if (inside(p, a, b)) next.add(p.id)
                pick(next)
              }}
            >
              {dots}
              {box && (
                <rect
                  x={Math.min(box.a.x, box.b.x)}
                  y={Math.min(box.a.y, box.b.y)}
                  width={Math.abs(box.b.x - box.a.x)}
                  height={Math.abs(box.b.y - box.a.y)}
                  fill="#08786a18"
                  stroke="#08786a"
                  strokeDasharray="5 3"
                />
              )}
            </svg>
          )}
          <div className="truncate">
            {compact
              ? 'Bubble area represents the number of drafts.'
              : under
                ? under.customer + ' · ' + under.subject
                : 'Shift-drag to add another area. Nearby dots suggest similar questions.'}
          </div>
        </div>
        <div className="map-key">
          {[...topics].map(([label, { color, ids }]) => (
            <button
              key={label}
              aria-pressed={ids.every((id) => picked.has(id))}
              onClick={() => pick(new Set(ids))}
            >
              <i style={{ background: color }} />
              <span className="truncate">{label}</span>
              <b>{ids.length}</b>
            </button>
          ))}
        </div>
      </div>
      <div className="line">
        <strong>{picked.size} selected</strong>
        <button
          className="primary"
          disabled={!picked.size || picked.size > 100}
          onClick={() => select(selected)}
        >
          Work on selected drafts
        </button>
      </div>
      {picked.size > 100 && (
        <button onClick={() => pick(new Set(selected.slice(0, 100).map((t) => t.id)))}>
          Keep newest 100 selected drafts
        </button>
      )}
      <details open={picked.size > 0 || undefined}>
        <summary>Check individual tickets</summary>
        <div className="map-list">
          {picked.size > 0 && (
            <button onClick={() => setShowAll(!showAll)}>
              {showAll ? 'Show selected only' : 'Show all drafts'}
            </button>
          )}
          {(picked.size && !showAll ? selected : items).map((t) => (
            <label key={t.id}>
              <input type="checkbox" checked={picked.has(t.id)} onChange={() => toggle(t.id)} />
              {t.customer} · {t.subject}
            </label>
          ))}
        </div>
      </details>
      <small>
        Newest 2,000 editable drafts · Local text embeddings and topic labels. Positions are approximate.
      </small>
    </div>
  )
}
