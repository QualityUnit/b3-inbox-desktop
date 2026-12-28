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
    [creating, create] = useState(false)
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
      {move && id && (
        <button title="Move selected guide into a category" onClick={() => create(!creating)}>
          <FolderPlus size={14} />
          Move to category
        </button>
      )}
      {creating && move && id && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const name = String(new FormData(e.currentTarget).get('folder')).trim()
            if (name) {
              move(id, name)
              create(false)
            }
          }}
        >
          <input
            name="folder"
            aria-label="Category name"
            placeholder="New or existing category"
            required
            autoFocus
            maxLength={100}
          />
          <button>Move</button>
        </form>
      )}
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
                title={d.path}
                aria-current={d.id === id ? 'page' : undefined}
                onClick={() => select(d.id)}
                draggable={!!move}
                onDragStart={(e) => {
                  e.dataTransfer.effectAllowed = 'move'
                  e.dataTransfer.setData('application/x-b3-guide', 'move')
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
    </div>
  )
}
