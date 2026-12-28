import React, { useState } from 'react'
import { ChevronDown, ChevronUp, GripVertical } from 'lucide-react'
import './sidebar.css'

const ids = ['queues', 'departments', 'team', 'knowledge', 'insights'] as const
type Id = (typeof ids)[number]
type Layout = { order: Id[]; collapsed: Id[] }
type Group = { standalone?: boolean; label: string; summary?: string; content: React.ReactNode }
const storageKey = 'sidebar.layout.v1'
function read(): Layout {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) || '{}')
    if (Array.isArray(saved.order) && Array.isArray(saved.collapsed)) {
      const known = (id: Id) => ids.includes(id)
      return {
        order: [
          ...new Set<Id>([
            ...saved.order
              .filter(known)
              .filter((k: Id) => saved.order.includes('knowledge') || k !== 'insights'),
            ...ids,
          ]),
        ],
        collapsed: saved.collapsed.filter(known),
      }
    }
  } catch {
    /* Use defaults if preferences are unavailable. */
  }
  return { order: [...ids], collapsed: [] }
}

export function Sidebar({ groups }: { groups: Record<Id, Group> }) {
  const [layout, setLayout] = useState(read)
  const [drag, setDrag] = useState<Id>()
  const [over, setOver] = useState<Id>()
  const { order, collapsed } = layout
  function save(next: Layout) {
    setLayout(next)
    try {
      localStorage.setItem(storageKey, JSON.stringify(next))
    } catch {
      /* In-memory only. */
    }
  }
  function move(id: Id, to: number) {
    if (to < 0 || to >= order.length) return
    const next = order.filter((k) => k !== id)
    next.splice(to, 0, id)
    save({ ...layout, order: next })
    requestAnimationFrame(() =>
      document.getElementById('side-' + id)?.scrollIntoView({ block: 'nearest' }),
    )
  }
  function end() {
    setDrag(undefined)
    setOver(undefined)
  }
  return (
    <nav className="sidebarSections" aria-label="Workspace navigation">
      {order.map((id, i) => {
        const { label, summary, content, standalone } = groups[id]
        const closed = !standalone && collapsed.includes(id)
        return (
          <div
            key={id}
            className={standalone ? 'sideGroup sideLink' : 'sideGroup'}
            data-section={id}
            data-drop={
              drag && over === id && drag !== id
                ? order.indexOf(drag) < i
                  ? 'after'
                  : 'before'
                : undefined
            }
            onDragOver={(e) => {
              if (drag) {
                e.preventDefault()
                e.dataTransfer.dropEffect = 'move'
                setOver(id)
              }
            }}
            onDrop={(e) => {
              if (drag) {
                e.preventDefault()
                move(drag, i)
                end()
              }
            }}
          >
            <div className="sideHeading" id={'side-' + id}>
              <span
                className="dragHandle"
                draggable
                title={'Drag to reorder ' + label}
                onDragStart={(e) => {
                  e.dataTransfer.setData('text/plain', id)
                  e.dataTransfer.effectAllowed = 'move'
                  setDrag(id)
                }}
                onDragEnd={end}
              >
                <GripVertical />
              </span>
              {standalone ? (
                content
              ) : (
                <button
                  className="sideToggle"
                  aria-expanded={!closed}
                  aria-controls={'group-' + id}
                  aria-label={label}
                  onClick={() =>
                    save({
                      ...layout,
                      collapsed: closed ? collapsed.filter((k) => k !== id) : [...collapsed, id],
                    })
                  }
                >
                  <span className="truncate">{label}</span>
                  <ChevronDown />
                </button>
              )}
              <div className="moveSection">
                <button
                  disabled={!i}
                  aria-label={'Move ' + label + ' up'}
                  title="Move up"
                  onClick={() => move(id, i - 1)}
                >
                  <ChevronUp />
                </button>
                <button
                  disabled={i === order.length - 1}
                  aria-label={'Move ' + label + ' down'}
                  title="Move down"
                  onClick={() => move(id, i + 1)}
                >
                  <ChevronDown />
                </button>
              </div>
            </div>
            {closed && summary && (
              <button
                className="sideSummary"
                title={summary}
                onClick={() => save({ ...layout, collapsed: collapsed.filter((k) => k !== id) })}
              >
                <span className="truncate">{summary}</span>
              </button>
            )}
            {!standalone && (
              <div id={'group-' + id} hidden={closed}>
                {content}
              </div>
            )}
          </div>
        )
      })}
    </nav>
  )
}
