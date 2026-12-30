import React, { useState } from 'react'
import { FileText, Folder, FolderPlus } from 'lucide-react'
import type { GuideDrafts } from './GuideEditor'
export function GuideTree({
  docs,
  folders,
  id,
  select,
  drafts,
  move,
  personal = false,
}: {
  docs: { id: string; path: string }[]
  folders: Record<string, string>
  id?: string
  select: (id: string) => void
  drafts: GuideDrafts
  move?: (id: string, folder: string) => void
  personal?: boolean
}) {
  const [drag, start] = useState(''),
    [over, hover] = useState(''),
    [moving, setMoving] = useState('')
  const choices = React.useId()
  const groups = new Map<string, typeof docs>()
  for (const doc of docs) {
    const folder =
      folders[doc.id] ||
      doc.path
        .replace(/^knowledge\//, '')
        .split(/[\\/]/)
        .slice(0, -1)
        .join(' / ') ||
      'General'
    if (!groups.has(folder)) groups.set(folder, [])
    groups.get(folder)!.push(doc)
  }
  if (move && docs.length && !groups.has('General')) groups.set('General', [])
  return (
    <div className="libraryTree">
      {[...groups]
        .sort(([a], [b]) => Number(a === 'General') - Number(b === 'General'))
        .map(([folder, rows]) => (
          <details
            key={folder}
            open={rows.some((d) => d.id === id)}
            className={over === folder ? 'dropHere' : ''}
            onDragOver={(e) => {
              if (move && drag) {
                e.preventDefault()
                e.dataTransfer.dropEffect = 'move'
                hover(folder)
              }
            }}
            onDragLeave={(e) => {
              if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget))
                hover('')
            }}
            onDrop={(e) => {
              e.preventDefault()
              if (move && drag && !rows.some((d) => d.id === drag)) move(drag, folder)
              start('')
              hover('')
            }}
          >
            <summary>
              <Folder size={14} />
              {folder}
              <small>{rows.length}</small>
            </summary>
            {rows.map((d) => (
              <button
                key={d.id}
                title={move ? d.path + ' · Drag to a category or press F2' : d.path}
                aria-keyshortcuts={move ? 'F2' : undefined}
                onKeyDown={(e) => {
                  if (move && e.key === 'F2') {
                    e.preventDefault()
                    setMoving(d.id)
                  }
                }}
                aria-current={d.id === id ? 'page' : undefined}
                onClick={() => select(d.id)}
                draggable={!!move}
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = 'move'
                  e.dataTransfer.setData('application/x-b3-guide', 'move')
                  setMoving('')
                  start(d.id)
                }}
                onDragEnd={() => {
                  start('')
                  hover('')
                }}
              >
                <FileText size={14} />
                <span className="truncate">
                  {drafts.has(d.id) ? '• ' : ''}
                  {personal
                    ? d.path
                    : d.path
                        .split(/[\\/]/)
                        .pop()!
                        .replace(/(?: · [a-f0-9]{8})?\.(md|txt)$/i, '')
                        .replace(/[-_]/g, ' ')}
                </span>
              </button>
            ))}
          </details>
        ))}
      {move && drag && (
        <div
          className="categoryDrop"
          onDragOver={(e) => {
            e.preventDefault()
            e.dataTransfer.dropEffect = 'move'
          }}
          onDrop={(e) => {
            e.preventDefault()
            setMoving(drag)
            start('')
            hover('')
          }}
        >
          <FolderPlus size={15} /> New category
        </div>
      )}
      {move && moving && docs.some((d) => d.id === moving) && (
        <form
          className="categoryDrop"
          key={moving}
          onSubmit={(e) => {
            e.preventDefault()
            const name = String(new FormData(e.currentTarget).get('folder')).trim()
            if (name) {
              move(moving, name)
              setMoving('')
            }
          }}
        >
          <input
            name="folder"
            aria-label="Category name"
            placeholder="Category name"
            autoFocus
            required
            maxLength={240}
            list={choices}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault()
                setMoving('')
              }
            }}
            onBlur={() => setMoving('')}
          />
          <datalist id={choices}>
            {[...groups.keys()].map((folder) => (
              <option key={folder} value={folder} />
            ))}
          </datalist>
        </form>
      )}
    </div>
  )
}
