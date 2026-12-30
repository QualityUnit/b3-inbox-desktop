import { MergeReview } from './MergeReview'
import { Voice } from './PromptTools'
import React, { useState, useRef } from 'react'
import { useEditor, EditorContent } from '@tiptap/react'
import { Heading2, Bold, Italic, List, ListOrdered, Undo2, Redo2, History, Check, X } from 'lucide-react'
import type { Guide, Settings } from '../types'
import { guideExtensions } from './guideExtensions'

export type GuideDrafts = Map<string, { body: string; version: string; base?: string }>
export default function GuideEditor({
  guide,
  account,
  provider,
  drafts,
  saved,
  advanced,
  personalSave,
  readOnly = false,
}: {
  guide: Guide
  account: string
  provider?: Settings['provider']
  drafts: GuideDrafts
  saved: (g: Guide) => void
  advanced?: () => void
  personalSave?: (body: string) => Promise<Guide>
  readOnly?: boolean
}) {
  const initial = useRef(drafts.get(guide.id)).current
  const [dirty, mark] = useState(!!initial)
  const [active, focus] = useState(!!initial)
  const [busy, lock] = useState(false)
  const [error, warn] = useState('')
  const original = useRef('')
  const [other, conflict] = useState<Guide>()
  const editor = useEditor({
    editable: !readOnly,
    extensions: guideExtensions(),
    content: initial?.body ?? guide.body,
    contentType: 'markdown',
    editorProps: {
      attributes: {
        'data-voice': 'guide content',
        'aria-label': 'Guide content',
        role: 'textbox',
        'aria-multiline': 'true',
        spellcheck: personalSave ? 'false' : 'true',
      },
    },
    onCreate: ({ editor }) => {
      original.current = initial ? guide.body : editor.getMarkdown()
    },
    onUpdate: ({ editor }) => {
      focus(true)
      const body = editor.getMarkdown()
      if (body === original.current) {
        drafts.delete(guide.id)
        mark(false)
      } else {
        drafts.set(guide.id, {
          body,
          version: initial?.version ?? guide.version,
          base: initial?.base ?? guide.body,
        })
        mark(true)
      }
    },
  })
  if (!editor) return null
  const tools = [
    ['Heading', Heading2, () => editor.chain().focus().toggleHeading({ level: 2 }).run()],
    ['Bold', Bold, () => editor.chain().focus().toggleBold().run()],
    ['Italic', Italic, () => editor.chain().focus().toggleItalic().run()],
    ['Bullet list', List, () => editor.chain().focus().toggleBulletList().run()],
    ['Ordered list', ListOrdered, () => editor.chain().focus().toggleOrderedList().run()],
    ['Undo', Undo2, () => editor.chain().focus().undo().run()],
    ['Redo', Redo2, () => editor.chain().focus().redo().run()],
  ] as const
  async function save() {
    const pending = drafts.get(guide.id)
    if (readOnly || !pending || busy || !editor || other) return
    lock(true)
    warn('')
    editor.setEditable(false, false)
    try {
      const result = personalSave
        ? await personalSave(pending.body)
        : await window.inbox.saveGuide(account, guide.id, pending.version, pending.body)
      if (result) {
        if (drafts.get(guide.id) === pending) drafts.delete(guide.id)
        saved(result)
      }
    } catch (e) {
      if (provider && !personalSave && String(e).includes('This guide changed.')) {
        const latest = await window.inbox.guide(account, guide.id).catch(() => undefined)
        if (latest && latest.version !== pending.version) {
          conflict(latest)
          return
        }
      }
      warn(String(e).split('Error: ').pop() || 'Could not save guide.')
      if (!editor.isDestroyed) editor.setEditable(true, false)
    } finally {
      lock(false)
    }
  }
  return (
    <div
      className="inlineGuide"
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
          e.preventDefault()
          void save()
        }
      }}
    >
      <div className="guideBar" role="toolbar" aria-label="Guide formatting">
        {active && !readOnly ? (
          tools.map(([title, Icon, command]) => (
            <button
              key={title}
              aria-label={title}
              title={title}
              disabled={busy}
              onMouseDown={(e) => e.preventDefault()}
              onClick={command}
            >
              <Icon size={15} />
            </button>
          ))
        ) : (
          <span className="truncate" title={guide.path}>
            {guide.path}
          </span>
        )}
        {!readOnly && <Voice field="guide content" disabled={busy} />}
        {other ? (
          <button
            onClick={() => {
              conflict(undefined)
              editor.setEditable(true, false)
            }}
          >
            Keep editing
          </button>
        ) : dirty && !readOnly ? (
          <>
            <button className="primary" title="Save to local knowledge" disabled={busy} onClick={save}>
              <Check size={14} />
              Save
            </button>
            <button
              aria-label="Discard changes"
              title="Discard changes"
              disabled={busy}
              onClick={() => {
                if (window.confirm('Discard changes to this guide?')) {
                  drafts.delete(guide.id)
                  saved(guide)
                }
              }}
            >
              <X size={15} />
            </button>
          </>
        ) : (
          advanced && (
            <button
              aria-label="History, sharing and Markdown source"
              title="History, sharing and Markdown source"
              onClick={advanced}
            >
              <History size={16} />
            </button>
          )
        )}
      </div>
      {other && provider && (
        <MergeReview
          key={other.version + provider}
          account={account}
          provider={provider}
          base={drafts.get(guide.id)?.base ?? guide.body}
          local={drafts.get(guide.id)?.body ?? guide.body}
          remote={other.body}
          disabled={busy}
          accept={(text) => {
            if (text === other.body) drafts.delete(guide.id)
            else drafts.set(guide.id, { version: other.version, body: text, base: other.body })
            saved(other)
          }}
        />
      )}
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <EditorContent
        onFocusCapture={() => focus(true)}
        onClick={() => focus(true)}
        editor={editor}
        className="guideBody richMarkdown"
      />
    </div>
  )
}
