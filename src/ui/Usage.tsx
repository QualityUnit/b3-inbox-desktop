import { agentName } from './providers'
import { draftAhead } from '../core/draftAhead'
import { useCallback, useEffect, useState } from 'react'
import { RefreshCw, Settings2 } from 'lucide-react'
import type { Snapshot } from '../types'

type Limits = Awaited<ReturnType<typeof window.inbox.usage>>
const number = new Intl.NumberFormat()
const percent = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 })
const resetDate = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
})

function LimitsPanel() {
  const [result, setResult] = useState<Limits>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const refresh = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      setResult(await window.inbox.usage())
    } catch (e) {
      setResult(undefined)
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  return (
    <section aria-label="Codex limits" aria-busy={loading}>
      <div className="line">
        <strong>Codex limits</strong>
        {result?.plan && <span className="count">{result.plan}</span>}
        <button className="link right" disabled={loading} onClick={refresh}>
          <RefreshCw className={loading ? 'spin' : ''} />
          Refresh
        </button>
      </div>
      {loading && <p role="status">Checking your Codex account…</p>}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      {result && (
        <>
          <p>
            {result.windows.length
              ? 'These limits include usage across your Codex account. Reset times are local.'
              : 'Codex did not report usage limits for this account.'}
          </p>
          {result.windows.map(({ label, usedPercent, resetsAt, minutes }, i) => {
            const name = label || (minutes ? minutes + ' min' : 'Limit ' + (i + 1))
            return (
              <div className="limit-row" key={i}>
                <div className="line">
                  <strong>{name}</strong>
                  <span className="right">{percent.format(usedPercent)}% used</span>
                </div>
                <progress aria-label={name + ' used'} value={usedPercent} max={100} />
                <small>
                  {resetsAt == null || !Number.isFinite(new Date(resetsAt).valueOf())
                    ? 'Reset time unavailable'
                    : 'Resets ' + resetDate.format(resetsAt)}
                </small>
              </div>
            )
          })}
        </>
      )}
    </section>
  )
}

function Storage({ state }: { state: Snapshot }) {
  const [sizes, set] = useState<import('../storage/size').AccountBytes>()
  const [failed, fail] = useState(false)
  useEffect(() => {
    let live = true
    void window.inbox
      .diskUsage(state.accountId)
      .then((s) => {
        if (live) set(s)
      })
      .catch(() => {
        if (live) fail(true)
      })
    return () => {
      live = false
    }
  }, [state.accountId])
  const total = sizes ? sizes.database + sizes.files + sizes.vault : 0
  const size = (n: number) =>
    new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 }).format(n / 1048576) + ' MiB'
  const uncertain = state.items.filter((t) => t.status === 'uncertain').length
  return (
    <section aria-label="Account storage">
      <strong>Storage on this computer</strong>
      {!sizes ? (
        <p>{failed ? 'Storage estimate unavailable' : 'Measuring this account…'}</p>
      ) : (
        <>
          <p>
            {size(total)} · {state.protectedAccount ? 'Encrypted' : 'Protection unavailable'} ·{' '}
            {number.format(state.items.length)} tickets in view
          </p>
          <dl>
            {(
              [
                ['Database', sizes.database],
                ['Files', sizes.files],
                ['Vault', sizes.vault],
              ] as const
            ).map(([label, n]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{size(n)}</dd>
              </div>
            ))}
          </dl>
        </>
      )}
      <p>{state.syncing ? 'Syncing tickets…' : state.notice || 'No sync in progress'}</p>
      {uncertain > 0 && (
        <p role="alert">{uncertain} actions need verification in the helpdesk before retrying.</p>
      )}
      {state.team.error && <p role="alert">{state.team.error}</p>}
    </section>
  )
}

function Forecast({ tokens, measured }: { tokens: number; measured: number }) {
  const [requests, plan] = useState('1000')
  const [price, rate] = useState('')
  const total = Math.ceil((tokens / measured) * Number(requests))
  const valid =
    Number.isSafeInteger(total) && Number.isSafeInteger(Number(requests)) && Number(requests) > 0
  const cost = (total * Number(price)) / 1e6
  return (
    <details>
      <summary>Estimate future token usage</summary>
      <p>
        Uses your average per measured draft or revision. Actual usage depends on conversation length and
        model.
      </p>
      <label>
        Planned drafts and revisions
        <input type="number" min="1" value={requests} onChange={(e) => plan(e.target.value)} />
      </label>
      <label>
        Optional blended USD per million tokens
        <input type="number" min="0" step="any" value={price} onChange={(e) => rate(e.target.value)} />
      </label>
      <p aria-live="polite">
        {valid ? number.format(total) + ' tokens' : 'Enter a positive whole number.'}
        {valid && price && Number.isFinite(cost) && cost >= 0
          ? ' · $' + cost.toFixed(2) + ' estimated API cost'
          : ''}
      </p>
      <small>Subscription fees and provider quotas are separate.</small>
    </details>
  )
}
export function Usage({ state, openSettings }: { state: Snapshot; openSettings: () => void }) {
  const { drafts, revisions, tokens, measured } = state.activity
  const queue = draftAhead(state.settings, state.items)
  const used = state.autoDraftsToday ?? 0
  const cap = state.settings.dailyDraftLimit
  const slots = cap ? Math.max(0, Math.min(cap - used, queue.slots)) : queue.slots
  const codex = state.settings.mode !== 'demo' && state.settings.provider === 'codex'
  return (
    <>
      <div className="scroll usage-panel">
        {codex ? (
          <LimitsPanel />
        ) : state.settings.provider !== 'demo' ? (
          <p>{agentName[state.settings.provider]} · Check account limits in your agent.</p>
        ) : (
          <p>Demo activity stays local. No AI account is connected.</p>
        )}
        <section aria-label="Draft queue">
          <div className="line">
            <strong>Replies to prepare ahead</strong>
            <span className="count">{queue.target || 'On demand'}</span>
          </div>
          <p>
            {queue.prepared} prepared · {queue.inFlight} in progress · {queue.failed} failed
          </p>
          {state.settings.mode !== 'demo' && (
            <p>
              {used}
              {cap ? ' / ' + cap : ''} automatic requests today · UTC
              {cap && used >= cap ? ' · Daily limit reached' : ''}
            </p>
          )}
          {queue.target > 0 && (
            <small>
              Up to {slots} more from this inbox
              {measured > 0 && slots > 0
                ? ' · About ' +
                  number.format(Math.ceil((tokens * slots) / measured)) +
                  ' tokens at your average per measured draft or revision'
                : ''}
            </small>
          )}
        </section>
        <section aria-label="Local activity">
          <strong>On this computer</strong>
          <p>Activity for this inbox and selected provider since tracking began.</p>
          <dl>
            <div>
              <dt>Drafts</dt>
              <dd>{number.format(drafts)}</dd>
            </div>
            <div>
              <dt>AI revisions</dt>
              <dd>{number.format(revisions)}</dd>
            </div>
            <div>
              <dt>Tokens</dt>
              <dd>{measured ? number.format(tokens) : '—'}</dd>
            </div>
          </dl>
          <p>
            {measured
              ? 'Token counts cover ' +
                number.format(measured) +
                (measured === 1 ? ' completed draft or revision' : ' completed drafts or revisions') +
                ' with reported usage.'
              : 'No completed drafts or revisions have reported token counts yet.'}
          </p>
          {state.discussionUsage && (
            <p>
              Ticket discussions · {number.format(state.discussionUsage.turns)} answers ·{' '}
              {state.discussionUsage.measured
                ? number.format(state.discussionUsage.tokens) + ' reported tokens'
                : 'Usage unavailable'}
            </p>
          )}
          {measured > 0 && <Forecast tokens={tokens} measured={measured} />}
        </section>
        <Storage state={state} key={state.accountId} />
      </div>
      <footer>
        <button onClick={openSettings}>
          <Settings2 />
          Account settings
        </button>
      </footer>
    </>
  )
}
