import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Sparkles } from 'lucide-react'
import type { Attachment } from '../agents/attachment'
import type { Item, Snapshot } from '../types'
import { FileInput, Voice } from './PromptTools'
import { agentName } from './providers'
const Answer = React.lazy(() => import('./AnswerMarkdown'))
export type Context = { view: string; rows?: Item[]; report?: string; selected?: Item[]; help?: boolean }
export function DialogAsk({ ask }: { ask: (c: Context) => void }) {
  const [host, set] = useState<Element | null>(null)
  useEffect(() => {
    const update = () => {
      const d = [...document.querySelectorAll('dialog[open]')].at(-1)
      set(
        d && !d.matches('.viewAssistant,.attachPreview')
          ? d.querySelector(':scope > header,:scope > .w-top')
          : null,
      )
    }
    update()
    const observer = new MutationObserver(update)
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['open'],
    })
    return () => observer.disconnect()
  }, [])
  if (!host) return null
  return createPortal(
    <button
      type="button"
      className="icon"
      title="Ask AI about this view"
      aria-label="Ask AI about this view"
      onClick={() =>
        ask({
          view: host.matches('.w-top')
            ? 'Project setup'
            : host.querySelector('h2')?.textContent?.split(' · ')[0].slice(0, 80) || 'Application help',
          help: true,
        })
      }
    >
      <Sparkles size={16} />
    </button>,
    host,
  )
}
type Reply = Awaited<ReturnType<typeof window.inbox.askView>>
export function ViewChat({
  context,
  state,
  children,
}: {
  context: Context
  state: Snapshot
  children: React.ReactNode
}) {
  const [mode, choose] = useState(
    state.settings.provider === 'demo' ? 'actions' : context.selected?.length ? 'selected' : 'all',
  )
  const rows = mode === 'selected' ? context.selected : context.rows
  return (
    <>
      {!context.help && (
        <div className="scopeTabs">
          {!!context.selected?.length && (
            <button aria-pressed={mode === 'selected'} onClick={() => choose('selected')}>
              Selected · {context.selected.length}
            </button>
          )}
          <button aria-pressed={mode === 'all'} onClick={() => choose('all')}>
            {context.view}
            {context.rows ? ' · ' + context.rows.length : ''}
          </button>
          <button aria-pressed={mode === 'actions'} onClick={() => choose('actions')}>
            Actions
          </button>
        </div>
      )}
      {mode === 'actions' && !context.help ? (
        children
      ) : (
        <Discussion key={mode} state={state} context={context} rows={rows ?? []} />
      )}
    </>
  )
}
function Discussion({ state, context, rows }: { state: Snapshot; context: Context; rows: Item[] }) {
  const [turns, set] = useState<{ question: string; reply: Reply }[]>([]),
    [text, type] = useState(''),
    [busy, wait] = useState(false),
    [error, warn] = useState('')
  const [file, attach] = useState<Attachment>()
  const last = useRef<HTMLDivElement>(null)
  const provider = state.settings.provider
  useEffect(() => {
    last.current?.scrollIntoView({ block: 'start' })
  }, [turns, busy])
  async function send() {
    const question = text.trim()
    if (!question || busy) return
    wait(true)
    warn('')
    try {
      const reply = await window.inbox.askView(state.accountId, {
        view: context.view,
        question,
        file,
        report: context.report,
        provider,
        tickets: rows.map((r) => [r.id, r.version]),
        history: turns.slice(-4).flatMap((t) => [t.question, t.reply.answer.slice(0, 4000)]),
      })
      set([...turns, { question, reply }])
      type('')
      attach(undefined)
    } catch (e) {
      warn(String(e).split('Error: ').pop() || 'Please retry.')
    } finally {
      wait(false)
    }
  }
  return (
    <div className="viewChat">
      <small>
        {provider === 'demo'
          ? 'Connect an AI agent in Settings to chat.'
          : agentName[provider] +
            ' · ' +
            (rows.length
              ? rows.length +
                ' tickets · Sends counts and up to 16 matching excerpts from cached tickets.'
              : context.report
                ? 'Sends the report summary.'
                : 'Only the view title and your conversation are included.')}
      </small>
      <div role="log" className="scroll">
        {turns.map(({ question, reply }, i) => (
          <div key={i} ref={i === turns.length - 1 && !busy ? last : undefined}>
            <b>{question}</b>
            <React.Suspense fallback="Loading…">
              <Answer text={reply.answer} sources={[]} docs={[]} open={() => {}} />
            </React.Suspense>
            {reply.searches.map((s) => (
              <details key={s.query}>
                <summary>
                  {s.query} · {s.matches} matches
                </summary>
                Examples reviewed · {s.ids.join(', ') || 'None'}
              </details>
            ))}
          </div>
        ))}
        {busy && (
          <div ref={last} role="status">
            <b>{text}</b>
            <p>Working…</p>
          </div>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      <textarea
        autoFocus
        aria-label="Ask about this view"
        data-voice="view question"
        placeholder={
          rows.length
            ? 'What issues appear most often in these tickets?'
            : 'Ask about ' + context.view + '…'
        }
        value={text}
        maxLength={2000}
        disabled={busy}
        onChange={(e) => type(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            void send()
          }
        }}
      />
      <div className="promptExtras">
        <Voice field="view question" disabled={busy} />
        <FileInput value={file} change={attach} disabled={busy} />
        <button
          className="primary"
          disabled={busy || !text.trim() || provider === 'demo'}
          onClick={send}
        >
          Ask AI
        </button>
      </div>
    </div>
  )
}
