import { analyze, type Sharing } from './analysisWorker'
import owl from './assets/bub-book.webp'
import { Bubbles } from './Bubbles'
import { useEffect, useState } from 'react'
import type { overlap } from '../knowledge/overlap'
import type { Item } from '../types'
type Result = ReturnType<typeof overlap>
export function Overlap({
  reportRef,
  scope,
  select,
  account,
  department,
  items,
  write,
}: {
  reportRef?: { current: unknown }
  scope?: Sharing
  select: (rows: Item[]) => void
  account: string
  department: string
  items: Item[]
  write: (name: string) => void
}) {
  const [expanded, expand] = useState(false)
  const [source, status] = useState('')
  const [compact, compactView] = useState(true)
  const [report, set] = useState<Result>(),
    [index, seek] = useState(0),
    [playing, play] = useState(false),
    [error, fail] = useState(false)
  const [topic, filter] = useState(''),
    [sort, rank] = useState('Tickets'),
    [focus, track] = useState('')
  useEffect(() => {
    let alive = true
    let cancel: (() => void) | undefined
    window.inbox
      .overlap(account, department)
      .then((report) => {
        if (alive)
          cancel = analyze<Result>(
            { report },
            scope,
            (data) => {
              set(data)
              seek(data.frames.length - 1)
            },
            () => fail(true),
            status,
          )
      })
      .catch(() => fail(true))
    return () => {
      alive = false
      cancel?.()
    }
  }, [account, department])
  useEffect(() => {
    if (!playing || !report) return
    if (index >= report.frames.length - 1) {
      play(false)
      return
    }
    const timer = setTimeout(() => seek(index + 1), 1500)
    return () => clearTimeout(timer)
  }, [playing, report, index])
  if (!report)
    return <p>{error ? 'Unable to load knowledge history.' : 'Comparing tickets and guides locally…'}</p>
  const { guides, frames } = report
  if (!frames.length) return <p>No snapshots yet.</p>
  const frame = frames[index],
    tickets = frame.tickets
  const previous = new Map(frames[index - 1]?.tickets.map((t) => [t.id, t]))
  const groups = new Map<string, { name: string; tickets: number; guides: number; matched: number }>()
  function group(name: string) {
    if (!groups.has(name)) groups.set(name, { name, tickets: 0, guides: 0, matched: 0 })
    return groups.get(name)!
  }
  guides.forEach((g) => group(g.label).guides++)
  tickets.forEach((t) => {
    const r = group(t.label)
    r.tickets++
    if (t.matched) r.matched++
  })
  const score = (r: ReturnType<typeof group>) =>
    sort === 'Guides' ? r.guides : sort === 'Without source' ? r.tickets - r.matched : r.tickets
  const rows = [...groups.values()].sort((a, b) => score(b) - score(a))
  const before = frames[index - 1]?.tickets
  const prior = new Map<string, number>()
  before?.forEach((t) => prior.set(t.label, (prior.get(t.label) ?? 0) + 1))
  const palette = [
    '#189b92',
    '#9362df',
    '#387de2',
    '#d65785',
    '#d7712c',
    '#648f39',
    '#bc518e',
    '#3979a3',
  ]
  const names = [
    ...new Set([...frames.flatMap((f) => f.tickets.map((t) => t.label)), ...guides.map((g) => g.label)]),
  ].sort()
  const tone = (name: string) =>
    name === 'Ungrouped' ? '#647991' : palette[names.indexOf(name) % palette.length]
  const difference = (name: string) => group(name).tickets - (prior.get(name) || 0)
  const rising = before && [...rows].sort((a, b) => difference(b.name) - difference(a.name))[0]
  const highlight = topic ? groups.get(topic) : rising && difference(rising.name) > 0 ? rising : rows[0]
  const insight = highlight
    ? highlight.name +
      ' · ' +
      highlight.tickets +
      ' open' +
      (before
        ? ' (' +
          new Intl.NumberFormat('en', { signDisplay: 'exceptZero' }).format(difference(highlight.name)) +
          ')'
        : '') +
      ' · ' +
      (highlight.tickets - highlight.matched) +
      ' without a recorded guide.'
    : 'No tickets or guides in this view.'
  const shown = (label: string) => !topic || topic === label
  const active = tickets.find((t) => t.id === focus)

  const subjects = new Map(items.map((t) => [t.id, t.subject]))
  const eligible = new Set(tickets.filter((t) => t.label === topic).map((t) => t.id))
  const drafts = items.filter(
    (t) => eligible.has(t.id) && t.draft && ['ready', 'review'].includes(t.status),
  )
  return (
    <div
      className="overlap"
      ref={(node) => {
        if (reportRef)
          reportRef.current = node
            ? {
                snapshot: frame.at,
                selected: topic || undefined,
                tickets: tickets.length,
                guides: guides.length,
                top: rows.slice(0, 20).map((r) => ({ ...r, name: r.name.slice(0, 70) })),
              }
            : undefined
      }}
    >
      {source && <small>{source}</small>}
      <div className="line">
        <h3>
          {tickets.length} open tickets · {guides.length} current guides
        </h3>
        <span>{tickets.filter((t) => t.matched).length} with a guide</span>
      </div>
      {frames.length > 1 && (
        <div className="line replay">
          <button
            disabled={frames.length < 2}
            onClick={() => {
              if (index === frames.length - 1) seek(0)
              play(!playing)
            }}
          >
            {playing ? 'Pause' : 'Play'}
          </button>
          <input
            aria-label="Snapshot"
            type="range"
            min={0}
            max={frames.length - 1}
            value={index}
            disabled={frames.length < 2}
            onChange={(e) => {
              play(false)
              seek(+e.target.value)
            }}
          />
          <span>
            {new Date(frame.at).toLocaleString()} · {index + 1}/{frames.length}
          </span>
        </div>
      )}
      <div className="atlas">
        <div>
          {compact ? (
            <Bubbles
              points={tickets}
              previous={before}
              peak={Math.max(...frames.map((f) => f.tickets.length))}
              choose={(name) => {
                filter(name)
                play(false)
              }}
              active={shown}
              color={tone}
              coverage={(name) => groups.get(name)!.matched / groups.get(name)!.tickets}
            />
          ) : (
            <svg viewBox="0 0 600 380" aria-label="Open tickets and current guides">
              {guides.map((g) => (
                <rect
                  key={g.id}
                  x={g.x - 5}
                  y={g.y - 5}
                  width="10"
                  height="10"
                  rx="2"
                  fill="#7150b5"
                  opacity={shown(g.label) ? 1 : 0.12}
                  onClick={() => {
                    filter(g.label)
                    track('')
                    play(false)
                  }}
                >
                  <title>{g.path}</title>
                </rect>
              ))}
              {tickets.map((t) => {
                const from = previous.get(t.id)
                return (
                  <g key={t.id} opacity={shown(t.label) || focus === t.id ? 1 : 0.12}>
                    {from && (
                      <line
                        x1={from.x}
                        x2={t.x}
                        y1={from.y}
                        y2={t.y}
                        stroke="#477884"
                        strokeDasharray="4 3"
                      />
                    )}
                    <circle
                      style={{ cx: t.x + 'px', cy: t.y + 'px' }}
                      r={focus === t.id ? 8 : 5}
                      stroke={focus === t.id ? 'black' : 'white'}
                      fill={t.matched ? '#06786a' : '#c66a10'}
                      onClick={() => track(t.id === focus ? '' : t.id)}
                    >
                      <title>
                        {t.id} · {t.label}
                      </title>
                    </circle>
                  </g>
                )
              })}
            </svg>
          )}
          {compact ? (
            <div className="line">
              <small>Size · open tickets　 Ring · guide coverage</small>
            </div>
          ) : (
            <div className="line">
              <span style={{ color: '#7150b5' }}>■ Guide</span>
              <span style={{ color: '#06786a' }}>● With guide</span>
              <span style={{ color: '#a64b00' }}>● No recorded guide</span>
            </div>
          )}
          {!compact &&
            active &&
            guides.filter((g) => active.refs.includes(g.id)).map((g) => <p key={g.id}>{g.path}</p>)}
          {!compact && focus && (
            <button onClick={() => track('')}>
              {focus} · {active?.label || 'Outside this snapshot'} ×
            </button>
          )}
        </div>
        <div className="map-key">
          <button onClick={() => compactView(!compact)}>
            {compact ? 'Show tickets and guides' : 'Show clusters'}
          </button>
          <select aria-label="Rank topics by" value={sort} onChange={(e) => rank(e.target.value)}>
            {['Tickets', 'Guides', 'Without source'].map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
          <button
            aria-pressed={!topic}
            onClick={() => {
              filter('')
              track('')
            }}
          >
            All topics
          </button>
          <small>Tickets / guides · change</small>
          {rows.map((r) => (
            <button
              key={r.name}
              aria-pressed={topic === r.name}
              onClick={() => {
                filter(topic === r.name ? '' : r.name)
                track('')
                play(false)
              }}
            >
              {compact && <i style={{ background: tone(r.name) }} />}
              <span className="truncate" title={r.name}>
                {r.name}
              </span>
              <b>
                {r.tickets} / {r.guides}{' '}
                {before && (
                  <small>
                    {new Intl.NumberFormat('en', { signDisplay: 'exceptZero' }).format(
                      difference(r.name),
                    )}
                  </small>
                )}
              </b>
            </button>
          ))}
        </div>
      </div>
      <div className="owl-note">
        <img src={owl} alt="" />
        <div key={insight}>{insight}</div>
      </div>
      {topic && (
        <div className="line">
          <b>
            {topic} · {groups.get(topic)?.matched || 0} tickets with a source
          </b>
          {index === frames.length - 1 && !playing && drafts.length > 0 && (
            <button className="primary" onClick={() => select(drafts.slice(0, 100))}>
              Work on {drafts.length > 100 ? 'newest 100' : drafts.length} drafts
            </button>
          )}
          <button onClick={() => write(topic)}>Document solution</button>
        </div>
      )}
      <details onToggle={(e) => expand(e.currentTarget.open)}>
        <summary>Inspect tickets and guides</summary>
        {expanded && guides.filter((g) => shown(g.label)).map((g) => <p key={g.id}>{g.path}</p>)}
        {expanded &&
          tickets
            .filter((t) => shown(t.label))
            .map((t) => (
              <button
                className="example"
                key={t.id}
                onClick={() => {
                  compactView(false)
                  play(false)
                  track(t.id)
                  document.querySelector('.overlap .atlas')?.scrollIntoView({ block: 'nearest' })
                }}
              >
                {t.id} · {subjects.get(t.id) || t.label}
              </button>
            ))}
      </details>
      <details>
        <summary>About this map</summary>
        <small>
          Local snapshots of up to 500 open tickets against today’s first 500 guides. A recorded source
          means a matching guide path was attached, not that the reply was correct. Topic positions are
          estimates.
        </small>
      </details>
    </div>
  )
}
