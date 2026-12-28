import { createPortal } from 'react-dom'
import React, { useRef, useState } from 'react'
import { Mic, Paperclip, X } from 'lucide-react'
import type { Attachment } from '../agents/attachment'
import './promptTools.css'
export function Voice({ field, disabled }: { field: string; disabled?: boolean }) {
  const key = navigator.platform.includes('Mac')
    ? '⌘⇧D'
    : navigator.platform.includes('Win')
      ? 'Win + H'
      : 'system shortcut'
  return (
    <button
      type="button"
      className="voiceButton"
      title={'Dictate · ' + key}
      aria-label={'Dictate ' + field}
      data-dictate={field}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
    >
      <Mic size={16} />
    </button>
  )
}
export function FileInput({
  value,
  change,
  disabled,
}: {
  value?: Attachment
  change: (file?: Attachment) => void
  disabled?: boolean
}) {
  const input = useRef<HTMLInputElement>(null)
  const modal = useRef<HTMLDialogElement>(null)
  const [error, warn] = useState('')
  const [file, preview] = useState<Attachment>()
  const [reading, wait] = useState(false)
  const accept = '.txt,.md,.csv,.tsv,.json,.log,.xml,.yaml,.yml,.docx,.pdf'
  async function load(f: File) {
    warn('')
    preview(undefined)
    wait(true)
    modal.current?.showModal()
    try {
      const name = f.name
      if (!accept.split(',').includes('.' + name.split('.').pop()?.toLowerCase()) || name.length > 255)
        throw Error('Choose a supported file.')
      if (f.size > 8000000) throw Error('Choose a file under 8 MB.')
      const bytes = await f.arrayBuffer()
      const text = (
        /\.docx$/i.test(name)
          ? await window.inbox.wordAttachment(new Uint8Array(bytes))
          : /\.pdf$/i.test(name)
            ? await (await import('./pdfText')).pdfText(bytes)
            : new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      ).trim()
      if (!text || text.includes('\0')) throw Error('No readable text. Scanned documents need OCR.')
      if (text.length > 24000) throw Error('Use an excerpt of up to 24,000 characters.')
      preview({ name, text })
    } catch (e) {
      warn(e instanceof Error ? e.message : 'Could not read the file.')
    } finally {
      wait(false)
    }
  }
  return (
    <div className="promptAttachment">
      <input
        hidden
        ref={input}
        type="file"
        accept={accept}
        onChange={(e) => {
          const f = e.target.files?.[0]
          e.target.value = ''
          if (f) void load(f)
        }}
      />
      <button
        type="button"
        disabled={disabled || reading}
        title={value?.name || 'Attach a file to this AI request'}
        aria-label={value ? 'Review attachment ' + value.name : 'Attach file to AI message'}
        className={'attachButton' + (value ? ' attached' : '')}
        onClick={() => {
          if (value) {
            preview(value)
            warn('')
            modal.current?.showModal()
          } else input.current?.click()
        }}
      >
        <Paperclip size={16} />
        {value && <span className="truncate">{value.name}</span>}
      </button>
      {createPortal(
        <dialog ref={modal} className="attachPreview" onClose={() => preview(undefined)}>
          <header>
            <h2>{file?.name || 'AI attachment'}</h2>
            <button type="button" aria-label="Close preview" onClick={() => modal.current?.close()}>
              <X size={15} />
            </button>
          </header>
          <div className="scroll prefs">
            {reading ? (
              'Reading locally…'
            ) : error ? (
              <p role="alert">{error}</p>
            ) : (
              file && (
                <>
                  <p>
                    Only this text and filename go to the selected AI provider when you submit. Review
                    for sensitive information.
                  </p>
                  <pre>{file.text}</pre>
                </>
              )
            )}
          </div>
          <footer>
            {value && (
              <button
                type="button"
                onClick={() => {
                  change()
                  modal.current?.close()
                }}
              >
                Remove file
              </button>
            )}
            <button type="button" onClick={() => modal.current?.close()}>
              Cancel
            </button>
            {file && (
              <button
                type="button"
                className="primary"
                onClick={() => {
                  change(file)
                  modal.current?.close()
                }}
              >
                {value ? 'Keep file' : 'Attach text'}
              </button>
            )}
          </footer>
        </dialog>,
        document.body,
      )}
    </div>
  )
}
