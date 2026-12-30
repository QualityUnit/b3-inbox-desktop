import { departmentName } from '../core/departments'
import { analyze, sharing } from './analysisWorker'
import { ChartNoAxesColumn, ScatterChart, BookOpen, History, FlaskConical, Sparkles } from 'lucide-react'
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
  sources,
  configure,
  state,
  department,
  write,
  open,
  initial,
  select,
}: {
  sources: () => void
  configure: () => void
  askView: (context: import('./ViewChat').Context) => void
  state: Snapshot
  department: string
  write: (topic: string) => void
  open: (t: Item) => void
  initial: string
  select: (items: Item[]) => void
}) {
  const reportRef = useRef<unknown>(undefined)
  const [items, snapshot] = useState(() =>
    state.items
      .filter((x) => !department || x.department === department)
      .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)),
  )
  const [version, bump] = useState(0)
  const [tab, view] = useState(
    initial === 'map'
      ? 'Map'
      : initial === 'backtest'
        ? 'Backtest'
        : !items.length && !department && state.history.monthly
          ? 'History'
          : 'Inbox',
  )
  const newer = useMemo(() => {
    const live = state.items.filter((x) => !department || x.department === department)
    if (live.length !== items.length) return true
    const byId = new Map(items.map((t) => [t.id, t]))
    return live.some((t) => {
      const previous = byId.get(t.id)
      return (
        !previous ||
        previous.version !== t.version ||
        previous.revision !== t.revision ||
        previous.status !== t.status ||
        previous.updatedAt !== t.updatedAt
      )
    })
  }, [state.items, department, items])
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
    () =>
      archive && department
        ? { rows: [] as Series[], total: 0, tagged: 0, labels: [] as string[] }
        : series(state, items, groups || [], archive, days),
    [state.history, items, groups, archive, days, department],
  )
  const sorted =
    rising && !archive ? [...rows].sort((a, b) => b.count - b.previous! - (a.count - a.previous!)) : rows
  const current = sorted.find((r) => r.label === label) || sorted[0]
  const [hover, inspect] = useState<number>()
  const peak = Math.max(1, ...(current?.bars || []))
  const subject = archive
    ? 'History'
    : tab === 'Inbox'
      ? 'Ticket trends'
      : tab === 'Map'
        ? 'Ticket map'
        : tab
  const visible = useMemo(() => {
    const ids = new Set(rows.flatMap((r) => r.ids))
    return items.filter((t) => ids.has(t.id))
  }, [rows, items])
  const volume = hover !== undefined && labels[hover] ? current?.bars[hover] : peak
  return (
    <main className="workspacePage trends">
      <header>
        <Bub
          pose={
            tab === 'KB overlap'
              ? 'books'
              : tab === 'Inbox'
                ? 'graph'
                : tab === 'Map'
                  ? 'map'
                  : tab === 'History'
                    ? 'binoculars'
                    : 'search'
          }
        />
        <h2>Insights</h2>
        <span className="scopeLabel">
          {departmentName(state.departmentNames, department || state.settings.department) ||
            'All departments'}
        </span>
        {newer && tab !== 'Backtest' && !archive && (
          <button
            onClick={() => {
              snapshot(
                state.items
                  .filter((t) => !department || t.department === department)
                  .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)),
              )
              group(undefined)
              warn(false)
              status('')
              choose('')
              inspect(undefined)
              bump((n) => n + 1)
            }}
          >
            Refresh tickets
          </button>
        )}
        <button
          data-ask-view
          onClick={() =>
            askView({
              view: 'Insights · ' + subject,
              rows:
                archive ||
                tab === 'Backtest' ||
                tab === 'KB overlap' ||
                (tab === 'Map' && reportRef.current)
                  ? undefined
                  : tab === 'Map'
                    ? drafts
                    : visible,
              report:
                archive || tab === 'Inbox'
                  ? JSON.stringify({
                      total,
                      tagged,
                      period: [labels[0], labels.at(-1)],
                      counts: current?.bars,
                      top: sorted.slice(0, 20).map((r) => [r.label.slice(0, 70), r.count, r.previous]),
                      selected: current?.label?.slice(0, 70),
                    })
                  : JSON.stringify(reportRef.current),
            })
          }
        >
          <Sparkles size={15} aria-hidden />
          Ask AI
        </button>
      </header>
      <nav className="insightTabs" aria-label="Insights">
        {(
          [
            ['Inbox', 'Ticket trends', ChartNoAxesColumn],
            ['Map', 'Ticket map', ScatterChart],
            ['KB overlap', 'KB overlap', BookOpen],
            ['History', 'History', History],
            ['Backtest', 'Backtest', FlaskConical],
          ] as const
        ).map(([t, name, Icon]) => (
          <button
            key={t}
            aria-pressed={tab === t}
            onClick={() => {
              if (tab !== t) {
                view(t)
                choose('')
                inspect(undefined)
              }
            }}
          >
            <Icon size={16} aria-hidden />
            {name}
          </button>
        ))}
      </nav>
      <div className="scroll analysis" key={tab + version} aria-label={subject}>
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
            configure={configure}
            reportRef={reportRef}
            state={state}
            items={items}
            department={department || state.settings.department}
            write={write}
          />
        ) : (
          <>
            {tab === 'Inbox' && source && <small>{source}</small>}
            {!archive && (
              <div className="line trendFilters">
                <div className="interval" role="group" aria-label="Date range">
                  {[7, 30, 90].map((d) => (
                    <button
                      key={d}
                      aria-pressed={days === d}
                      onClick={() => {
                        range(d)
                        inspect(undefined)
                        choose('')
                      }}
                    >
                      {d} days
                    </button>
                  ))}
                </div>
                <select
                  aria-label="Sort topics"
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
                  vs. previous {days} days{items.length > 2000 ? ' · Latest 2,000 only' : ''}
                </small>
              </div>
            )}
            {archive && (!!department || !state.history.monthly || !total) ? (
              <div className="insightEmpty">
                <Bub pose="binoculars" />
                <h3>{department ? 'History covers all departments' : 'No historical tickets'}</h3>
                {department ? (
                  <button onClick={() => view('Inbox')}>View department trends</button>
                ) : (
                  <button className="primary" onClick={sources}>
                    Open knowledge sources
                  </button>
                )}
              </div>
            ) : !archive && !groups ? (
              <p>{error ? 'Unable to analyze local topics.' : 'Grouping questions locally…'}</p>
            ) : (
              <>
                {archive && (
                  <div className="line">
                    <strong>Monthly tickets</strong>
                    <span>
                      {labels.length === 1
                        ? new Date(labels[0] + '-01T00:00:00Z').toLocaleDateString(undefined, {
                            month: 'long',
                            year: 'numeric',
                            timeZone: 'UTC',
                          })
                        : labels[0] + ' – ' + labels.at(-1)}
                    </span>
                  </div>
                )}
                <div className="summary">
                  <span>
                    <strong>{total.toLocaleString()}</strong> {total === 1 ? 'ticket' : 'tickets'}
                  </span>
                  <span>
                    <strong>{tagged.toLocaleString()}</strong> grouped
                  </span>
                  <span>
                    <strong>{(total - tagged).toLocaleString()}</strong> unclassified
                  </span>
                </div>
                {current ? (
                  <div className="split">
                    <div className="ranking">
                      <h3>Topics</h3>
                      {sorted.map((r) => (
                        <button
                          className={current === r ? 'active' : ''}
                          aria-pressed={current === r}
                          key={r.label}
                          onClick={() => {
                            choose(r.label)
                            inspect(undefined)
                          }}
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
                    <div className="detail" key={current.label}>
                      <h3>
                        {current.label} · {Math.round((100 * current.count) / total)}% of tickets
                      </h3>
                      {labels.length === 1 ? (
                        <div className="monthShare">
                          <progress
                            aria-label={current.label + ' share of tickets'}
                            value={current.count}
                            max={total}
                          />
                          <span>
                            {current.count.toLocaleString()} of {total.toLocaleString()}{' '}
                            {total === 1 ? 'ticket' : 'tickets'}
                          </span>
                        </div>
                      ) : (
                        <>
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
                          <div
                            className="bars"
                            role="slider"
                            aria-label="Ticket count by date"
                            tabIndex={0}
                            aria-valuemin={0}
                            aria-valuemax={labels.length - 1}
                            aria-valuenow={hover ?? current.bars.indexOf(peak)}
                            aria-valuetext={labels[hover ?? current.bars.indexOf(peak)] + ' · ' + volume}
                            onFocus={() => inspect(current.bars.indexOf(peak))}
                            onBlur={() => inspect(undefined)}
                            onKeyDown={(e) => {
                              const i = hover ?? current.bars.indexOf(peak)
                              if (
                                ![
                                  'Home',
                                  'End',
                                  'ArrowLeft',
                                  'ArrowRight',
                                  'ArrowUp',
                                  'ArrowDown',
                                ].includes(e.key)
                              )
                                return
                              e.preventDefault()
                              inspect(
                                e.key === 'Home'
                                  ? 0
                                  : e.key === 'End'
                                    ? labels.length - 1
                                    : Math.max(
                                        0,
                                        Math.min(
                                          labels.length - 1,
                                          i + (['ArrowLeft', 'ArrowDown'].includes(e.key) ? -1 : 1),
                                        ),
                                      ),
                              )
                            }}
                            onMouseLeave={() => inspect(undefined)}
                          >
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
                        </>
                      )}
                      {current.label !== 'Ungrouped' && (
                        <button className="primary" onClick={() => write(current.label)}>
                          Document solution
                        </button>
                      )}
                      {!archive && <p>Recent tickets</p>}
                      {current.ids.slice(0, 8).map((id) => {
                        const t = items.find((t) => t.id === id)
                        if (!t) return null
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
                <details>
                  <summary>About these counts</summary>
                  <p>
                    {archive
                      ? 'Tickets by creation month. Reply tags can overlap. The first and last months may be partial.'
                      : 'Latest ticket update in UTC. Topics use draft labels and similarity across questions in the local inbox.'}
                  </p>
                </details>
              </>
            )}
          </>
        )}
      </div>
    </main>
  )
}
