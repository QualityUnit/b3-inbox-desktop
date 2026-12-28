import { Voice, FileInput } from './PromptTools'
import type { Attachment } from '../agents/attachment'
import { useState } from 'react'
import type { Snapshot } from '../types'
import type { Command } from '../agents/commands'
import type { Job } from '../core/tasks'

const names = { sync: 'Sync tickets', index: 'Rebuild knowledge', draft: 'Fill draft queue' }
export function Schedules({ state, refresh }: { state: Snapshot; refresh: () => Promise<void> }) {
  const [error, warn] = useState('')
  const [changed, set] = useState<Partial<Record<Job, string>>>({})
  async function save(task: Job, minutes: number) {
    try {
      await window.inbox.schedule(state.accountId, task, minutes)
      await refresh()
      warn('')
      set((v) => ({ ...v, [task]: undefined }))
    } catch {
      warn('Choose 5 to 43200 minutes.')
    }
  }
  return (
    <>
      <p>Runs while this account is active. Jobs cannot send or resolve tickets.</p>
      <p>Sync may start AI drafting and share drafts with your team.</p>
      <details>
        <summary>When jobs run</summary>Missed runs resume once when available. Startup sync is separate.
      </details>
      {state.settings.mode === 'demo' && <p>Demo schedules are saved but will not run automatically.</p>}
      {state.schedules.map((row) => (
        <form
          key={row.task}
          onSubmit={(e) => {
            e.preventDefault()
            void save(row.task, Number(changed[row.task] ?? (row.minutes || 60)))
          }}
        >
          <h4>{names[row.task]}</h4>
          <p>
            {row.minutes
              ? 'Every ' + row.minutes + ' min · Next ' + new Date(row.next).toLocaleString()
              : 'Paused'}
          </p>
          {row.last && (
            <p>
              Last run {new Date(row.last).toLocaleString()} · {row.status}
            </p>
          )}
          <div className="line">
            <label>
              Interval in minutes
              <input
                aria-label={names[row.task] + ' interval'}
                type="number"
                min="5"
                max="43200"
                required
                value={changed[row.task] ?? (row.minutes || 60)}
                onChange={(e) => set({ ...changed, [row.task]: e.target.value })}
              />
            </label>
            <button type="submit">{row.minutes ? 'Update' : 'Enable'}</button>
            {!!row.minutes && (
              <button type="button" onClick={() => save(row.task, 0)}>
                Pause
              </button>
            )}
          </div>
        </form>
      ))}
      {error && <p role="alert">{error}</p>}
    </>
  )
}
export function Commands({
  state,
  apply,
  askKnowledge,
  asking,
  selection,
}: {
  state: Snapshot
  apply: (c: Command) => void
  askKnowledge: (text: string, file?: Attachment) => void
  asking: boolean
  selection: string
}) {
  const [input, set] = useState('')
  const [file, attach] = useState<Attachment>()
  const [proposed, show] = useState<Command>()
  const [error, warn] = useState('')
  const [busy, wait] = useState(false)
  const [bound, bind] = useState('')
  return (
    <>
      <p>
        Ask in your own words or choose a shortcut. Your request and any attached text go to the
        configured agent. AI can draft and revise replies. It cannot approve, send or close tickets.
      </p>
      {state.settings.provider === 'demo' && (
        <p>Demo · use the exact shortcuts below. Connect an AI provider for natural language.</p>
      )}
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          if (!input.trim() || busy) return
          wait(true)
          warn('')
          show(undefined)
          try {
            const c = await window.inbox.plan(state.accountId, input, file)
            if (c.action === 'help') warn('Try one action at a time using the examples below.')
            else {
              show(c)
              bind(selection)
            }
          } catch {
            warn('Could not plan that request. Check the provider or try a shortcut.')
          } finally {
            wait(false)
          }
        }}
      >
        <label>
          What should I do?
          <input
            data-voice="AI command"
            autoFocus
            maxLength={2000}
            disabled={busy}
            placeholder="Schedule indexing every 6 hours"
            value={input}
            onChange={(e) => {
              set(e.target.value)
              show(undefined)
            }}
          />
        </label>
        <div className="promptExtras">
          <Voice field="AI command" disabled={busy} />
          <FileInput
            disabled={busy}
            value={file}
            change={(f) => {
              attach(f)
              show(undefined)
            }}
          />
        </div>
        <button className="primary" disabled={!input.trim() || busy}>
          {busy ? 'Planning…' : 'Preview action'}
        </button>
        <button
          type="button"
          disabled={busy || asking || !input.trim()}
          onClick={() => askKnowledge(input, file)}
        >
          Ask company knowledge
        </button>
      </form>
      {error && <p role="alert">{error}</p>}
      {proposed && (
        <div className="notice">
          <strong>
            {proposed.action} {proposed.value}
          </strong>
          {proposed.action === 'schedule' && (
            <p>
              Repeat every {proposed.value.split(' ')[1]} minutes while active. Sync and drafting may use
              your AI subscription.
            </p>
          )}
          {bound !== selection ? (
            <p>The selection changed. Preview again.</p>
          ) : (
            <button type="button" onClick={() => apply(proposed)}>
              Apply action
            </button>
          )}
        </div>
      )}
      <h4>Try a shortcut</h4>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {['search refund', 'revise Make this shorter', 'similar', 'trends', 'schedule index 360'].map(
          (x) => (
            <button
              type="button"
              disabled={busy}
              key={x}
              onClick={() => {
                set(x)
                show(undefined)
                warn('')
              }}
            >
              {x}
            </button>
          ),
        )}
      </div>
      <details style={{ marginTop: 14 }}>
        <summary>All shortcuts</summary>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
          {[
            'inbox',
            'ready',
            'needs input',
            'in progress',
            'completed',
            'search refund',
            'department Support',
            'account Sales',
            'next',
            'previous',
            'similar',
            'select all',
            'clear',
            'revise Make this shorter',
            'retry',
            'knowledge refund policy',
            'editor',
            'trends',
            'backtest',
            'skills',
            'usage',
            'sync',
            'index',
            'draft',
            'tasks',
            'schedule index 360',
            'target 0',
            'target 10',
            'range 2026-01-01 2026-01-31',
            'pause sync',
          ].map((x) => (
            <button
              type="button"
              key={x}
              disabled={busy}
              onClick={() => {
                set(x)
                show(undefined)
                warn('')
              }}
            >
              {x}
            </button>
          ))}
        </div>
      </details>
    </>
  )
}
