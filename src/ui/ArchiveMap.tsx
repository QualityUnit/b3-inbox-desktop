import { departmentName } from '../core/departments'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Bubbles } from './Bubbles'
import type { Api } from '../types'
type Result = Awaited<ReturnType<Api['archiveMap']>>
const palette = [
  '#009b90',
  '#8170eb',
  '#e57b32',
  '#3488d5',
  '#d75285',
  '#89a638',
  '#c05841',
  '#5683a6',
  '#a85cc9',
  '#009db9',
  '#947443',
  '#5379da',
  '#bd6775',
]
const centers = [
  [252, 174],
  [424, 111],
  [105, 93],
  [409, 270],
  [106, 260],
  [283, 311],
  [275, 49],
  [531, 193],
  [505, 307],
  [45, 174],
  [525, 63],
  [185, 322],
  [179, 48],
]
export function ArchiveMap({
  reportRef,
  departmentNames,
  account,
  enabled,
  drafts,
  names,
  children,
}: {
  reportRef?: { current: unknown }
  departmentNames?: Record<string, string>
  account: string
  enabled: boolean
  drafts: number
  names: Record<string, string>
  children: ReactNode
}) {
  const [mode, change] = useState<'tag' | 'cluster' | 'drafts'>(drafts ? 'drafts' : 'tag')
  const [data, set] = useState<Record<string, Result['groups']>>({})
  const [label, pick] = useState<string>()
  const [page, go] = useState(0)
  const [rows, show] = useState<Result['rows']>([])
  const [error, warn] = useState(false)
  useEffect(() => {
    if (!enabled) return
    let valid = true
    Promise.all([window.inbox.archiveMap(account, 'tag'), window.inbox.archiveMap(account, 'cluster')])
      .then(([a, b]) => {
        if (valid) {
          set({ tag: a.groups, cluster: b.groups })
          if (!drafts && !a.groups.length && b.groups.length) change('cluster')
        }
      })
      .catch(() => {
        if (valid) warn(true)
      })
    return () => {
      valid = false
    }
  }, [account, enabled])
  useEffect(() => {
    show([])
    if (!enabled || mode === 'drafts' || label === undefined) return
    let valid = true
    window.inbox
      .archiveMap(account, mode, label, page * 40)
      .then((r) => {
        if (valid) show(r.rows)
      })
      .catch(() => {
        if (valid) warn(true)
      })
    return () => {
      valid = false
    }
  }, [label, page, mode, account, enabled])
  const groups = data[mode] || []
  const ranked = groups.filter((g) => g.label && g.label !== 'Ungrouped')
  const points = useMemo(
    () =>
      groups
        .filter((g) => g.label && g.label !== 'Ungrouped')
        .slice(0, 13)
        .map(({ label, n }, i) => ({
          label: Object.hasOwn(names, label) ? names[label] : label,
          n,
          x: centers[i][0],
          y: centers[i][1],
        })),
    [groups, names],
  )
  if (!enabled) return children
  if (error)
    return (
      <>
        <p>Could not load the local archive.</p>
        {children}
      </>
    )
  if (!data.tag) return <p>Loading local map…</p>
  if (!data.tag.length && !data.cluster.length) return children
  const total = groups.reduce((s, g) => s + g.n, 0)
  const selected = groups.find((g) => g.label === label)
  const name = (key: string) => (Object.hasOwn(names, key) ? names[key] : key || 'No topic tag')
  const select = (key: string) => {
    pick(key === label ? undefined : key)
    go(0)
  }
  return (
    <div
      className="ticket-map"
      ref={(node) => {
        if (reportRef)
          reportRef.current = node
            ? mode === 'drafts'
              ? undefined
              : {
                  archive: true,
                  mode,
                  total,
                  groups: ranked.slice(0, 20).map((g) => [name(g.label).slice(0, 70), g.n]),
                  selected: selected?.label?.slice(0, 70),
                }
            : undefined
      }}
    >
      <div className="line">
        <div className="line">
          {(['tag', 'cluster', 'drafts'] as const).map((m) => (
            <button
              key={m}
              aria-pressed={m === mode}
              disabled={m !== 'drafts' && !data[m]?.length}
              className={m === mode ? 'primary' : ''}
              onClick={() => {
                change(m)
                pick(undefined)
                go(0)
              }}
            >
              {m === 'tag' ? 'Reply topics' : m === 'cluster' ? 'Text clusters' : 'Drafts'}
            </button>
          ))}
        </div>
        {mode !== 'drafts' && (
          <strong>
            {total.toLocaleString()} archived {total === 1 ? 'ticket' : 'tickets'}
          </strong>
        )}
      </div>
      {mode === 'drafts' ? (
        children
      ) : (
        <>
          <p>
            {mode === 'tag'
              ? ranked.reduce((n, g) => n + g.n, 0).toLocaleString() +
                ' grouped by most frequent reply tag · Human and AI replies'
              : 'Subject and message similarity'}{' '}
            · Read only
          </p>
          <div className="atlas">
            <div>
              {points.length ? (
                <Bubbles
                  groups={points}
                  peak={(ranked[0]?.n || 1) * 1.6}
                  active={(l) => label === undefined || name(label) === l}
                  color={(l) => palette[ranked.findIndex((g) => name(g.label) === l)]}
                  choose={(l) => select(ranked.find((g) => name(g.label) === l)!.label)}
                />
              ) : (
                <p>No classified groups</p>
              )}
              <small>Size · ticket count{ranked.length > 13 ? ' · Largest 13 groups' : ''}</small>
            </div>
            <div className="map-key">
              {[...ranked, ...groups.filter((g) => !g.label || g.label === 'Ungrouped')].map(
                ({ label: key, n }, i) => (
                  <button key={key} aria-pressed={key === label} onClick={() => select(key)}>
                    <i style={{ background: palette[i] || '#959fa5' }} />
                    <span className="truncate" title={name(key)}>
                      {name(key)}
                    </span>
                    <b>{n.toLocaleString()}</b>
                  </button>
                ),
              )}
            </div>
          </div>
          {selected && (
            <>
              <div className="line">
                <strong>
                  {name(selected.label)} · {page * 40 + 1}–{Math.min(selected.n, (page + 1) * 40)} of{' '}
                  {selected.n.toLocaleString()}
                </strong>
                {selected.n > 40 && (
                  <>
                    <button disabled={!page} onClick={() => go(page - 1)}>
                      Previous
                    </button>
                    <button disabled={(page + 1) * 40 >= selected.n} onClick={() => go(page + 1)}>
                      Next
                    </button>
                  </>
                )}
              </div>
              {rows.map((r) => (
                <p className="archiveRow" key={r.id}>
                  <b>{r.subject || r.id}</b> · {r.created} ·{' '}
                  {departmentName(departmentNames, r.department || '') || r.channel}{' '}
                  {r.n > 0 && ' · ' + r.n + (r.n === 1 ? ' reply' : ' replies')}
                  {r.preview && (
                    <>
                      <br />
                      {r.preview}
                    </>
                  )}
                </p>
              ))}
            </>
          )}
        </>
      )}
    </div>
  )
}
