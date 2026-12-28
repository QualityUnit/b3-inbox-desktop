import { departmentName } from '../core/departments'
import { useEffect, useRef, useState } from 'react'
import type { Snapshot } from '../types'
import type { ArchiveResult } from '../knowledge/conversations'
import { importConversationFile } from '../knowledge/conversation-file'

export function ConversationImport({ state }: { state: Snapshot }) {
  const s = state.settings
  if (s.mode === 'demo' || !state.protectedAccount) return null
  return <Panel key={JSON.stringify([state.accountId, s.mode, s.host, s.department])} state={state} />
}

function Panel({ state }: { state: Snapshot }) {
  const { accountId, settings: s } = state
  const [list, set] = useState<ArchiveResult>()
  const [pending, filter] = useState(false)
  const [offset, page] = useState(0)
  const [current, select] = useState<ArchiveResult>()
  const [draft, edit] = useState('')
  const [checked, check] = useState(false)
  const [busy, work] = useState(false)
  const [notice, notify] = useState('')
  const [error, warn] = useState('')
  const [from, start] = useState(s.historyFrom || ''),
    [to, end] = useState(s.historyTo || '')
  const [progress, track] = useState<{ read: number; imported: number; skipped: number }>()
  const active = useRef<AbortController | null>(null)
  const api = window.inbox
  const ticket = current?.thread
  const total = pending ? list?.pending : list?.total
  const [opened, open] = useState(false)
  const [reload, refresh] = useState(0)
  useEffect(() => () => active.current?.abort(), [])
  useEffect(() => {
    if (!opened) return
    let live = true
    api
      .conversations(accountId, { op: 'list', pending, offset })
      .then((data) => {
        if (live) {
          if (offset && !data.rows.length) page(0)
          set(data)
        }
      })
      .catch(() => {
        if (live) warn('Cannot load the local archive.')
      })
    return () => {
      live = false
    }
  }, [accountId, offset, pending, reload, opened])
  function reset() {
    select(undefined)
    edit('')
    check(false)
  }
  async function run(fn: () => Promise<void>) {
    if (busy) return
    work(true)
    warn('')
    notify('')
    try {
      await fn()
    } catch (err) {
      warn(
        String(err instanceof Error ? err.message : err).replace(
          /^Error invoking remote method '[^']+': Error: /,
          '',
        ),
      )
    } finally {
      work(false)
      refresh((v) => v + 1)
    }
  }
  async function load(file: File) {
    const job = new AbortController()
    active.current = job
    track({ read: 0, imported: 0, skipped: 0 })
    reset()
    try {
      await importConversationFile(
        file,
        file.name,
        (rows) =>
          api.conversations(accountId, {
            op: 'import',
            rows,
            from: from || undefined,
            to: to || undefined,
          }),
        track,
        job.signal,
      )
      notify('Import complete. Open Ticket map to see the groups.')
    } catch (err) {
      const reason = job.signal.aborted
        ? 'Import stopped.'
        : String(err instanceof Error ? err.message : err)
      throw Error(reason + ' Completed batches are saved. Reimport to resume.')
    } finally {
      active.current = null
      page(0)
      filter(false)
    }
  }
  async function finish(save: boolean) {
    if (!ticket) return
    if (save) {
      if (!checked || !draft.trim()) return
      await api.saveGuide(accountId, '', '', draft)
      notify('Saved to this account’s notebook. The guide can now inform AI drafts.')
    }
    await api.conversations(accountId, { op: 'dismiss', id: ticket.id })
    reset()
  }
  return (
    <details onToggle={(e) => open(e.currentTarget.open)}>
      <summary>Import conversations{list?.total ? ' · ' + list.total.toLocaleString() : ''}</summary>
      <p>
        Local archive for <b>{s.host}</b>
        {s.department ? ' · ' + departmentName(state.departmentNames, s.department) : ''}. No AI calls or
        customer replies.
      </p>
      <details>
        <summary>Export format and retention</summary>
        <p>
          Choose a UTF-8 JSON array or one ticket per JSONL line. Use the exact source and account below.
          Keep messages in order and label AI messages as assistant.
        </p>
        <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
          {JSON.stringify(
            {
              host: s.host,
              source: s.mode,
              id: '001',
              created: '2026-01-15',
              department: s.department,
              subject: 'Invoice',
              messages: [
                { role: 'customer', text: 'Where is my invoice?' },
                { role: 'agent', text: 'Open Billing, then Invoices.' },
              ],
            },
            null,
            2,
          )}
        </pre>
        <p>
          Stored in this encrypted account database until you delete the import or erase the profile.
          Inbox cleanup does not remove imports. Existing ticket IDs are skipped. Imports never enter the
          reply queue.
        </p>
      </details>
      <div className="line">
        <label>
          From (UTC)
          <input type="date" disabled={busy} value={from} onChange={(e) => start(e.target.value)} />
        </label>
        <label>
          Through (UTC)
          <input type="date" disabled={busy} value={to} onChange={(e) => end(e.target.value)} />
        </label>
      </div>
      <label>
        Import JSON or JSONL
        <input
          type="file"
          accept=".json,.jsonl,.ndjson"
          disabled={busy || !!(from && to && from > to)}
          onChange={(e) => {
            const file = e.target.files?.[0]
            e.target.value = ''
            if (file) void run(() => load(file))
          }}
        />
      </label>
      {from && to && from > to && <p role="alert">Choose an end date on or after the start date.</p>}
      {progress && (
        <p role="status">
          {progress.read.toLocaleString()} processed · {progress.imported.toLocaleString()} imported ·{' '}
          {progress.skipped.toLocaleString()} duplicate or outside dates
        </p>
      )}
      {busy && active.current && (
        <>
          <progress aria-label="Importing local tickets" />
          <button type="button" onClick={() => active.current?.abort()}>
            Stop after this batch
          </button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!!list?.total && (
        <>
          <div className="line">
            <button
              type="button"
              disabled={busy}
              aria-pressed={!pending}
              onClick={() => {
                reset()
                filter(false)
                page(0)
              }}
            >
              All {list.total.toLocaleString()}
            </button>
            <button
              type="button"
              disabled={busy}
              aria-pressed={pending}
              onClick={() => {
                reset()
                filter(true)
                page(0)
              }}
            >
              Guide suggestions {list.pending.toLocaleString()}
            </button>
          </div>
          {ticket ? (
            <div>
              <button type="button" disabled={busy} onClick={reset}>
                Back to tickets
              </button>
              <h4>{ticket.subject || ticket.id}</h4>
              <div style={{ maxHeight: 240, overflow: 'auto', overflowWrap: 'anywhere' }}>
                {ticket.messages.map((m, i) => (
                  <p key={i} style={{ whiteSpace: 'pre-wrap' }}>
                    <b>
                      {m.role} {m.at}
                    </b>
                    <br />
                    {m.text}
                  </p>
                ))}
              </div>
              {current?.suggestion && (
                <>
                  <label>
                    Suggested guide · edit before saving
                    <textarea
                      rows={8}
                      style={{ width: '100%' }}
                      value={draft}
                      disabled={busy}
                      onChange={(e) => {
                        edit(e.target.value)
                        check(false)
                      }}
                    />
                  </label>
                  <p>
                    Extracted from a past reply. Redaction is partial. Remove private details and verify
                    the advice. Saved guides can be sent to your selected AI provider as context.
                  </p>
                  <label className="line">
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={checked}
                      onChange={(e) => check(e.target.checked)}
                    />
                    I verified the guidance and removed private information.
                  </label>
                  <div className="line">
                    <button type="button" disabled={busy} onClick={() => void run(() => finish(false))}>
                      Dismiss suggestion
                    </button>
                    <button
                      type="button"
                      className="primary"
                      disabled={busy || !checked || !draft.trim()}
                      onClick={() => void run(() => finish(true))}
                    >
                      Save reviewed guide
                    </button>
                  </div>
                </>
              )}
            </div>
          ) : (
            <>
              <div className="map-key">
                {list.rows.map((r) => (
                  <button
                    type="button"
                    disabled={busy}
                    key={r.id}
                    onClick={() =>
                      void run(async () => {
                        const data = await api.conversations(accountId, { op: 'read', id: r.id })
                        select(data)
                        edit(data.suggestion || '')
                        check(false)
                      })
                    }
                  >
                    <span className="truncate">{r.subject || r.id}</span>
                    <small>
                      {r.created} · {r.cluster}
                    </small>
                  </button>
                ))}
              </div>
              <div className="line">
                {!!total && total > 10 && (
                  <>
                    <button
                      type="button"
                      disabled={busy || offset === 0}
                      onClick={() => page(offset - 10)}
                    >
                      Previous
                    </button>
                    <small>
                      {offset + 1}–{Math.min(offset + 10, total)} of {total}
                    </small>
                    <button
                      type="button"
                      disabled={busy || offset + 10 >= total}
                      onClick={() => page(offset + 10)}
                    >
                      Next
                    </button>
                  </>
                )}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    if (
                      window.confirm(
                        'Delete all ' +
                          list.total +
                          ' imported conversations and pending suggestions in this account scope? Saved guides, legacy previews, source files and live tickets are unchanged.',
                      )
                    )
                      void run(async () => {
                        await api.conversations(accountId, { op: 'clear', confirm: true })
                        reset()
                        track(undefined)
                        notify('Removed imported conversations.')
                        page(0)
                        filter(false)
                      })
                  }}
                >
                  Delete imported conversations
                </button>
              </div>
            </>
          )}
        </>
      )}
    </details>
  )
}
