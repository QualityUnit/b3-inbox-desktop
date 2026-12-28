import { departmentName } from '../core/departments'
import { analyze, sharing } from './analysisWorker'
import { Bub } from './Bub'
import { useRef, useEffect, useMemo, useState } from 'react'
import type { Snapshot, Item } from '../types'
import type { Cluster } from '../knowledge/topics'
import { Backtest } from './Backtest'
import { Overlap } from './Overlap'
import { ArchiveMap } from './ArchiveMap'
import { TicketMap } from './TicketMap'
import './trends.css'
const names: Record<string, string> = {
  access: 'Account access',
  mail: 'Email delivery',
  social: 'Social channels',
  billing: 'Billing',
  migration: 'Migration',
  payout: 'Affiliate payouts',
  attribution: 'Attribution',
  tracking: 'Tracking',
  automation: 'Automation',
  demo: 'Demo requests',
  marketing: 'Marketing',
  calls: 'Calls',
  chat: 'Chat',
}
const day = 86400000
type Series = Cluster & { bars: number[]; count: number; previous?: number }
function series(state: Snapshot, items: Item[], clusters: Cluster[], archive: boolean, days: number) {
  const h = state.history
  const now = new Date(),
    start = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1) - days * day
  const dates = new Map(items.map((t) => [t.id, Date.parse(t.updatedAt)]))
  const result: Series[] = []
  let labels: string[] = [],
    total = 0,
    tagged = 0
  if (archive) {
    const months = h.monthly || {}
    const first = h.since?.slice(0, 7),
      last = h.until?.slice(0, 7)
    if (first && last) {
      const from = new Date(first + '-01T00:00:00Z'),
        to = new Date(last + '-01T00:00:00Z')
      for (let i = 0; i < 12 && to >= from; i++) {
        labels.unshift(to.toISOString().slice(0, 7))
        to.setUTCMonth(to.getUTCMonth() - 1)
      }
    }
    for (const key of labels) {
      total += months[key]?.total || 0
      tagged += months[key]?.tagged || 0
    }
    for (const [key, label] of Object.entries(names)) {
      const bars = labels.map((date) => months[date]?.[key] || 0)
      const count = bars.reduce((a, b) => a + b, 0)
      if (count) result.push({ label, ids: [], bars, count })
    }
  } else {
    labels = Array.from({ length: days }, (_, i) => new Date(start + i * day).toISOString().slice(0, 10))
    for (const c of clusters) {
      const bars = labels.map(() => 0),
        ids: string[] = []
      let previous = 0
      for (const id of c.ids) {
        const t = dates.get(id)!,
          i = Math.floor((t - start) / day)
        if (i >= 0 && i < days && t <= now.getTime()) {
          bars[i]++
          ids.push(id)
        } else if (i < 0 && i >= -days) previous++
      }
      total += ids.length
      if (c.label !== 'Ungrouped') tagged += ids.length
      if (ids.length) result.push({ ...c, ids, count: ids.length, previous, bars })
    }
  }
  return { labels, total, tagged, rows: result.sort((a, b) => b.count - a.count) }
}
export function Trends({
  askView,
  state,
  department,
  write,
  open,
  initial,
  select,
}: {
  askView: (context: import('./ViewChat').Context) => void
  state: Snapshot
  department: string
  write: (topic: string) => void
  open: (t: Item) => void
  initial: string
  select: (items: Item[]) => void
}) {
  const reportRef = useRef<unknown>(undefined)
  const [items] = useState(() =>
    state.items
      .filter((x) => !department || x.department === department)
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)),
  )
  const [tab, view] = useState(
    initial === 'map'
      ? 'Map'
      : initial === 'backtest'
        ? 'Backtest'
        : !items.length && !department && state.history.monthly
          ? 'History'
          : 'Inbox',
  )
  const drafts = useMemo(
    () => items.filter((t) => t.draft && ['ready', 'review'].includes(t.status)).slice(0, 2000),
    [items],
  )
  const scope = sharing(state, department)
  const [source, status] = useState('')
  const [days, range] = useState(30),
    [label, choose] = useState(''),
    [groups, group] = useState<Cluster[]>(),
    [error, warn] = useState(false)
  const [rising, sort] = useState(false)
  useEffect(() => {
    if (tab !== 'Inbox' || groups) return
    return analyze(
      {
        mapMode: false,
        items: items.slice(0, 2000).map((t) => ({
          id: t.id,
          subject: t.subject.slice(0, 300),
          text: t.messages.find((x) => x.role === 'customer')?.text.slice(0, 700) || '',
          group: t.draft?.group || '',
        })),
      },
      scope,
      group,
      () => warn(true),
      status,
    )
  }, [tab, items, groups])
  const archive = tab === 'History'
  const { rows, total, tagged, labels } = useMemo(
    () => series(state, items, groups || [], archive, days),
    [state.history, items, groups, archive, days],
  )
  const sorted =
    rising && !archive ? [...rows].sort((a, b) => b.count - b.previous! - (a.count - a.previous!)) : rows
  const current = sorted.find((r) => r.label === label) || sorted[0]
  const [hover, inspect] = useState<number>()
  const peak = Math.max(1, ...(current?.bars || []))
  const volume = hover !== undefined && labels[hover] ? current?.bars[hover] : peak
  return (
    <main className="workspacePage trends">
      <header>
        {tab !== 'KB overlap' && (
          <Bub
            pose={
              tab === 'Inbox'
                ? 'graph'
                : tab === 'Map'
                  ? 'map'
                  : tab === 'History'
                    ? 'binoculars'
                    : 'search'
            }
          />
        )}
        <h2>Insights</h2>
        <button
          data-ask-view
          onClick={() =>
            askView({
              view: 'Insights · ' + tab,
              rows:
                archive ||
                tab === 'Backtest' ||
                tab === 'KB overlap' ||
                (tab === 'Map' && reportRef.current)
                  ? undefined
                  : tab === 'Map'
                    ? drafts
                    : items,
              report:
                archive || tab === 'Inbox'
                  ? JSON.stringify({
                      total,
                      tagged,
                      period: [labels[0], labels.at(-1)],
                      top: sorted.slice(0, 20).map((r) => [r.label.slice(0, 70), r.count, r.previous]),
                      selected: current?.label?.slice(0, 70),
                    })
                  : JSON.stringify(reportRef.current),
            })
          }
        >
          Ask AI
        </button>
      </header>
      <div className="scroll analysis">
        <div className="line">
          <div className="line">
            {['Inbox', 'Map', 'KB overlap', 'History', 'Backtest'].map((t) => (
              <button
                key={t}
                aria-pressed={tab === t}
                disabled={t === 'History' && !!department}
                className={tab === t ? 'primary' : ''}
                onClick={() => {
                  view(t)
                  choose('')
                }}
              >
                {t === 'Inbox' ? 'Ticket trends' : t === 'Map' ? 'Ticket map' : t}
              </button>
            ))}
          </div>
          <b>{departmentName(state.departmentNames, department) || 'All departments'}</b>
        </div>
        {tab === 'KB overlap' ? (
          <Overlap
            reportRef={reportRef}
            scope={scope}
            select={select}
            account={state.accountId}
            department={department}
            items={items}
            write={write}
          />
        ) : tab === 'Map' ? (
          <ArchiveMap
            reportRef={reportRef}
            departmentNames={state.departmentNames}
            account={state.accountId}
            enabled={
              (!department || department === state.settings.department) && state.settings.mode !== 'demo'
            }
            drafts={drafts.length}
            names={names}
          >
            <TicketMap scope={scope} items={drafts} select={select} />
          </ArchiveMap>
        ) : tab === 'Backtest' ? (
          <Backtest
            reportRef={reportRef}
            state={state}
            items={items}
            department={department || state.settings.department}
            write={write}
          />
        ) : (
          <>
            {tab === 'Inbox' && source && <small>{source}</small>}
            <details>
              <summary>About these counts</summary>
              <p>
                {archive
                  ? 'Eligible tickets by creation month · up to 12 months in the selected range. Reply tags overlap. Edge months may be partial.'
                  : 'Current local tickets by latest update · UTC including today. Groups use AI draft labels, common concepts and local latent semantic analysis. Counts reflect the cached inbox.'}
              </p>
            </details>
            {!archive && (
              <div className="line">
                <select value={days} onChange={(e) => range(+e.target.value)}>
                  {[7, 30, 90].map((d) => (
                    <option key={d} value={d}>
                      Last {d} days
                    </option>
                  ))}
                </select>
                <select
                  value={String(rising)}
                  onChange={(e) => {
                    sort(e.target.value === 'true')
                    choose('')
                  }}
                >
                  <option value="false">Most discussed</option>
                  <option value="true">Largest increase</option>
                </select>
                <small>
                  Change vs prior {days} days{items.length > 2000 ? ' · newest 2,000 tickets only' : ''}
                </small>
              </div>
            )}
            {archive && !state.history.monthly ? (
              <p>Enable historical learning and reindex a compatible LiveAgent archive in Knowledge.</p>
            ) : !archive && !groups ? (
              <p>{error ? 'Unable to analyze local topics.' : 'Grouping questions locally…'}</p>
            ) : (
              <>
                <div className="summary">
                  <span>
                    <strong>{total.toLocaleString()}</strong> tickets
                  </span>
                  <span>
                    <strong>{tagged.toLocaleString()}</strong> grouped
                  </span>
                  <span>
                    <strong>{total - tagged}</strong> unclassified
                  </span>
                </div>
                {current ? (
                  <div className="split">
                    <div className="ranking">
                      <h3>Topics</h3>
                      {sorted.map((r) => (
                        <button
                          className={current === r ? 'active' : ''}
                          key={r.label}
                          onClick={() => choose(r.label)}
                        >
                          <span>{r.label}</span>
                          <b>{r.count.toLocaleString()}</b>
                          <small>
                            {r.previous === undefined
                              ? ''
                              : (r.count > r.previous ? '+' : '') + (r.count - r.previous)}
                          </small>
                          <i style={{ width: (100 * r.count) / rows[0].count + '%' }} />
                        </button>
                      ))}
                    </div>
                    <div className="detail">
                      <h3>
                        {current.label} · {Math.round((100 * current.count) / total)}% of tickets
                      </h3>
                      <div className="line volume">
                        <b>
                          {hover !== undefined && labels[hover]
                            ? labels[hover]
                            : 'Peak ' + (archive ? 'month' : 'day')}
                        </b>
                        <span>
                          {volume} {volume === 1 ? 'ticket' : 'tickets'}
                        </span>
                      </div>
                      <div className="bars" onMouseLeave={() => inspect(undefined)}>
                        {current.bars.map((n, i) => (
                          <div
                            key={i}
                            title={labels[i] + ' · ' + n}
                            onMouseEnter={() => inspect(i)}
                            className={hover === i ? 'focus' : ''}
                          >
                            <i
                              style={{
                                height: (100 * n) / peak + '%',
                                background: n === peak ? '#08685e' : '#64b6a4',
                              }}
                            />
                          </div>
                        ))}
                      </div>
                      <div className="line">
                        <small>{labels[0]}</small>
                        <small>{labels.at(-1)}</small>
                      </div>
                      <details>
                        <summary>View counts</summary>
                        {labels.map((l, i) => (
                          <div className="line" key={l}>
                            {l}
                            <b>{current.bars[i]}</b>
                          </div>
                        ))}
                      </details>
                      {current.label !== 'Ungrouped' && (
                        <button className="primary" onClick={() => write(current.label)}>
                          Document solution
                        </button>
                      )}
                      <p>
                        {archive
                          ? 'Only tag counts are available in this archive.'
                          : 'Recent examples · open a ticket to review the conversation.'}
                      </p>
                      {current.ids.slice(0, 8).map((id) => {
                        const t = items.find((t) => t.id === id)!
                        return (
                          <button key={id} className="example" onClick={() => open(t)}>
                            {t.subject || id}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                ) : (
                  <p>No classified topics in this period.</p>
                )}
              </>
            )}
          </>
        )}
      </div>
    </main>
  )
}
