import React, { useEffect, useState } from 'react'
import type { GuideHit } from '../knowledge/search'
import './finder.css'

export type Selection = { id: string; query: string }
export function GuideFinder({
  account,
  open,
  docs,
  selected,
  initial,
}: {
  account: string
  open: (choice: Selection) => void
  docs?: Omit<GuideHit, 'excerpt'>[]
  selected?: string
  initial?: Pick<Selection, 'query'>
}) {
  const [query, setQuery] = useState(initial?.query ?? '')
  const [results, setResults] = useState<GuideHit[]>([])
  const [status, setStatus] = useState('')
  const [limit, setLimit] = useState(40)
  const text = query.trim()
  useEffect(() => {
    setLimit(40)
    setResults([])
    setStatus(text ? 'Searching…' : '')
    if (!text) return
    let active = true
    const timer = setTimeout(async () => {
      try {
        const hits = await window.inbox.searchGuides(account, text, 'hybrid')
        if (active) {
          setResults(hits)
          setStatus(
            hits.length
              ? hits.length + (hits.length === 1 ? ' guide' : ' guides')
              : 'No matching guides',
          )
        }
      } catch {
        if (active) setStatus('Search unavailable. Try again.')
      }
    }, 180)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [account, text, docs])
  const items = text ? results : (docs ?? [])
  return (
    <div className="guide-finder">
      <input
        type="search"
        aria-label="Search knowledge"
        placeholder="Search knowledge"
        maxLength={256}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {(text || docs) && <small role="status">{text ? status : docs?.length + ' guides'}</small>}
      {items.slice(0, limit).map((d) => (
        <button
          className={'guide-hit ' + (selected === d.id ? 'chosen' : '')}
          key={d.id}
          title={d.path}
          onClick={() => open({ id: d.id, query })}
        >
          <span>
            {d.edited ? '• ' : ''}
            {d.path
              .split(/[\\/]/)
              .pop()
              ?.replace(/(?: · [a-f0-9]{8})?\.(md|txt)$/i, '')
              .replace(/[-_]/g, ' ')}
          </span>
          {/[\\/]/.test(d.path) && (
            <small className="location">
              {d.path
                .split(/[\\/]/)
                .slice(0, -1)
                .filter((t) => t !== 'knowledge')
                .join(' › ')}
            </small>
          )}
          {'excerpt' in d && (
            <small>
              {String(d.excerpt)
                .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
                .replace(/(#{1,6} |\*\*|__)/g, '')}
            </small>
          )}
        </button>
      ))}
      {items.length > limit && (
        <button onClick={() => setLimit(limit + 40)}>
          Show more · {items.length - limit} remaining
        </button>
      )}
    </div>
  )
}
