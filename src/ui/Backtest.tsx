import { agentName } from './providers'
import { draftCalls } from '../agents/search'
import { departmentName } from '../core/departments'
import { useEffect, useRef, useState } from 'react'
import { pair, sample, metrics, type Sample, type Outcome } from '../knowledge/samples'
import type { Snapshot, Item } from '../types'
import {
  changedCases,
  runCases,
  runScope,
  pin,
  remembered,
  type Evaluation,
} from '../knowledge/regression'
export function Backtest(props: Parameters<typeof EvaluationPanel>[0]) {
  return <EvaluationPanel key={JSON.stringify([runScope(props.state), props.department])} {...props} />
}
function EvaluationPanel({
  reportRef,
  configure,
  state,
  items,
  department,
  write,
}: {
  configure: () => void
  reportRef?: { current: unknown }
  state: Snapshot
  items: Item[]
  department: string
  write: (topic: string) => void
}) {
  const scope = runScope(state)
  const saved = remembered(scope, department)
  const [cases, set] = useState<Sample[]>(() => saved?.cases ?? items.flatMap((t) => pair(t) ?? []))
  const [checked, check] = useState(false),
    [busy, run] = useState(false),
    [limit, size] = useState(saved?.cases.length ?? 10),
    [error, warn] = useState('')
  const stop = useRef(false)
  const [kept, keep] = useState(!!saved)
  const [drawn, draw] = useState(false)
  const [results, add] = useState<Evaluation[]>(saved?.results ?? [])
  const [changed, mark] = useState<number[] | undefined>()
  const [progress, track] = useState({ done: 0, total: 0 })
  const stats = metrics(results),
    count = Math.min(limit, cases.length)
  const complete = results.length === count && count > 0
  useEffect(() => {
    stop.current = false
    return () => {
      stop.current = true
    }
  }, [])
  useEffect(() => {
    let current = true
    mark(undefined)
    if (!complete || busy) return
    const suite = { scope, department, cases: cases.slice(0, count), results }
    if (kept) pin(suite)
    void changedCases(window.inbox, state.accountId, suite)
      .then((rows) => {
        if (current) mark(rows)
      })
      .catch(() => {
        if (current) warn('Unable to verify current knowledge. Check account access.')
      })
    return () => {
      current = false
    }
  }, [results, cases, busy, count, kept])
  async function start(indices?: number[]) {
    if (!checked || busy || state.settings.provider === 'demo') return
    const batch = indices ?? Array.from({ length: count }, (_, i) => i)
    run(true)
    check(false)
    track({ done: 0, total: batch.length })
    stop.current = false
    if (!complete) add([])
    warn('')
    try {
      await runCases(
        window.inbox,
        state.accountId,
        cases,
        complete ? results : [],
        batch,
        () => stop.current,
        (rows) => {
          add(rows)
          track((p) => ({ ...p, done: p.done + 1 }))
        },
      )
    } catch (e) {
      warn('Stopped. ' + String(e))
    } finally {
      run(false)
    }
  }
  function forget() {
    pin()
    keep(false)
    size(10)
    set(items.flatMap((t) => pair(t) ?? []))
    draw(false)
    check(false)
    add([])
    warn('')
  }
  return (
    <div
      className="audit"
      ref={(node) => {
        if (reportRef)
          reportRef.current = node
            ? { available: cases.length, selected: count, tested: results.length, metrics: stats }
            : undefined
      }}
    >
      {results.length > 0 && (
        <div className="scorecard">
          <div
            className="scoreDial"
            style={{ background: 'conic-gradient(#08685e ' + (stats.percent ?? 0) + '%,#dfe9e8 0)' }}
            aria-hidden="true"
          >
            <b>{stats.percent === null ? '—' : stats.percent + '%'}</b>
          </div>
          <div>
            <h3>{stats.percent === null ? 'No scored cases' : stats.percent + '% supported matches'}</h3>
            <span>
              {stats.matches} of {stats.scored} scored · {stats.excluded} excluded · {results.length} of{' '}
              {count} tested
            </span>
            <div className="outcomes">
              {(['match', 'partial', 'different', 'gap', 'unscorable'] as const).map((v) => {
                const n = results.filter((r) => r.verdict === v).length
                return n ? (
                  <span key={v} className={v}>
                    {v} <b>{n}</b>
                  </span>
                ) : null
              })}
            </div>
          </div>
        </div>
      )}
      {!results.length && <h3>Compare AI drafts with human replies</h3>}
      <details>
        <summary>How scoring works</summary>
        <p>
          The agent drafts from guides before seeing the human answer. The same provider then compares
          both replies. Partial answers, conflicts and gaps lower the score. Unscorable cases are
          excluded. Use a fresh sample to avoid testing on training cases.
        </p>
      </details>
      {complete && !busy && (
        <>
          <div className="line">
            <strong role="status">
              {changed === undefined
                ? 'Checking guide changes…'
                : changed.length
                  ? changed.length + ' cases need a rerun'
                  : 'Knowledge matches the last run'}
            </strong>
            {kept ? (
              <button onClick={forget}>Forget sample</button>
            ) : (
              <button onClick={() => keep(true)}>Keep sample until quit</button>
            )}
          </div>
          <p>
            {kept
              ? 'Questions, human replies and results stay in memory until you forget them or close this window.'
              : 'Keeping this sample replaces any previously kept sample.'}
          </p>
        </>
      )}
      <details open={!results.length || !!changed?.length}>
        <summary>Test setup · {count} selected</summary>
        <div className="line">
          <strong>
            {cases.length.toLocaleString()} {cases.length === 1 ? 'available pair' : 'available pairs'}
          </strong>
          {state.protectedAccount && state.settings.mode !== 'demo' && (
            <button
              type="button"
              disabled={busy || kept}
              onClick={async () => {
                check(false)
                warn('')
                run(true)
                try {
                  const { samples } = await window.inbox.conversations(state.accountId, {
                    op: 'samples',
                    department,
                  })
                  if (!samples?.length) {
                    warn('No eligible human replies. Import full conversations in Knowledge first.')
                    return
                  }
                  set(samples)
                  draw(false)
                  add([])
                } catch {
                  warn('Could not load the local conversation sample.')
                } finally {
                  check(false)
                  run(false)
                }
              }}
            >
              Use imported conversations
            </button>
          )}
          <label className="filePick">
            Import JSON
            <input
              disabled={busy || kept}
              type="file"
              accept=".json"
              onChange={async (e) => {
                const file = e.target.files?.[0]
                if (!file) return
                check(false)
                warn('')
                add([])
                set([])
                draw(false)
                try {
                  if (file.size > 5000000) throw Error()
                  const parsed = sample
                    .array()
                    .min(1)
                    .max(1000)
                    .parse(JSON.parse(await file.text()))
                  if (department && parsed.some((x) => x.department !== department)) throw Error()
                  set(parsed)
                } catch {
                  warn('Choose a JSON array with 1–1,000 pairs from this department, up to 5 MB.')
                }
              }}
            />
          </label>
        </div>
        <details>
          <summary>JSON format</summary>
          <code>
            {JSON.stringify([
              { question: 'How do I reset my password?', answer: 'Choose Reset password.' },
            ])}
          </code>
          <p>
            Optional fields · subject, department. Scope ·{' '}
            {departmentName(state.departmentNames, department) || 'active account'}
          </p>
        </details>
        {!!count && (
          <details>
            <summary>Inspect sample before running</summary>
            {cases.slice(0, count).map((c, i) => (
              <p key={i}>
                <b>{c.subject}</b> {c.question}
                <br />
                {c.answer}
              </p>
            ))}
          </details>
        )}
        {cases.length > 1 && (
          <div className="line">
            <button
              disabled={busy || kept || cases.length < 2}
              onClick={() => {
                const pool = [...cases]
                for (let i = pool.length - 1; i > 0; i--) {
                  const j = Math.floor(Math.random() * (i + 1))
                  ;[pool[i], pool[j]] = [pool[j], pool[i]]
                }
                set(pool)
                draw(true)
                check(false)
                add([])
              }}
            >
              Shuffle sample
            </button>
            <label>
              {drawn ? 'Random' : 'First'}{' '}
              <select
                aria-label="Sample size"
                disabled={busy || kept || cases.length < 2}
                value={count}
                onChange={(e) => {
                  size(Number(e.target.value))
                  add([])
                  check(false)
                }}
              >
                {[...new Set([1, 5, 10, 25, 50, 100, count, Math.min(100, cases.length)])]
                  .filter((n) => n <= cases.length)
                  .sort((a, b) => a - b)
                  .map((n) => (
                    <option key={n}>{n}</option>
                  ))}
              </select>{' '}
              {count === 1 ? 'case' : 'cases'}
            </label>
          </div>
        )}
        {state.settings.provider === 'demo' ? (
          <button onClick={configure}>Connect helpdesk &amp; AI</button>
        ) : (
          count > 0 && (
            <label>
              <input
                disabled={busy}
                type="checkbox"
                checked={checked}
                onChange={(e) => check(e.target.checked)}
              />{' '}
              I verified the replies and authorize sharing {count} {count === 1 ? 'case' : 'cases'} and
              requested guides with {agentName[state.settings.provider]} · up to{' '}
              {count * (draftCalls + 1)} calls.
            </label>
          )
        )}
        {state.settings.provider !== 'demo' && count > 0 && (
          <div className="line runActions">
            <button
              className="primary"
              disabled={!checked || busy || !count}
              onClick={() => void start()}
            >
              Run backtest
            </button>
            {!!changed?.length && (
              <button disabled={!checked || busy} onClick={() => void start(changed)}>
                Rerun changed cases ({changed.length})
              </button>
            )}
          </div>
        )}
      </details>
      {error && <p role="alert">{error}</p>}
      {(busy || results.length > 0) && (
        <>
          {busy && (
            <div className="line">
              <progress style={{ width: '75%' }} max={progress.total} value={progress.done} />
              <button
                onClick={() => {
                  stop.current = true
                  warn('Stopping after this case.')
                }}
              >
                Stop
              </button>
            </div>
          )}
          {!kept && <p>Leaving this tab clears unsaved results.</p>}
          {results.map((r, i) => (
            <details key={i}>
              <summary>
                {i + 1} · {changed?.includes(i) && 'Rerun needed · '}
                {r.previous && r.previous !== r.verdict && r.previous + ' → '}
                {r.verdict} · {cases[i].subject || cases[i].question.slice(0, 70)}
              </summary>
              <p>{cases[i].question}</p>
              <div className="answers">
                <div>
                  <b>Virtual answer</b>
                  <p>{r.virtual || 'No evidence'}</p>
                </div>
                <div>
                  <b>Human answer</b>
                  <p>{cases[i].answer}</p>
                </div>
              </div>
              <p>{r.reason}</p>
              <small>{r.refs.join(' · ')}</small>
              <div className="line">
                <label>
                  Reviewer score{' '}
                  <select
                    disabled={busy}
                    value={r.verdict}
                    onChange={(e) => {
                      const verdict = e.target.value as Outcome['verdict']
                      add((old) => old.map((x, j) => (j === i ? { ...x, verdict } : x)))
                    }}
                  >
                    {['match', 'partial', 'different', 'gap', 'unscorable'].map((v) => (
                      <option key={v}>{v}</option>
                    ))}
                  </select>
                </label>
                <button disabled={busy} onClick={() => write('Knowledge gap')}>
                  Document solution
                </button>
              </div>
            </details>
          ))}
        </>
      )}
    </div>
  )
}
