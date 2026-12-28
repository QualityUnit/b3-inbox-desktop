import { Voice } from './PromptTools'
import React, { useMemo, useState } from 'react'
import { inspectDraft, type Citation } from '../knowledge/quality'
import type { Item } from '../types'
import './quality.css'

export function DraftQuality({
  ticket,
  body,
  accountId,
}: {
  ticket: Item
  body: string
  accountId: string
}) {
  const { evidence, draft } = ticket
  const today = new Date().toISOString().slice(0, 10)
  const report = useMemo(
    () => inspectDraft(body, evidence, !!draft?.needsInput, today),
    [body, evidence, draft?.needsInput, today],
  )
  const [rule, setRule] = useState('')
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState('')
  function cite({ source, excerpt }: Citation) {
    return (
      <blockquote>
        <strong>
          [{source + 1}] {evidence[source].title}
        </strong>
        <br />
        {excerpt}
      </blockquote>
    )
  }
  async function remember() {
    if (!accountId || !rule.trim() || saving) return
    setSaving(true)
    setStatus('')
    try {
      const guide = await window.inbox.saveGuide(accountId, '', '', rule.trim())
      if (!guide) throw Error()
      setRule('')
      setStatus('Saved in the local knowledge notebook for future drafts.')
    } catch {
      setStatus('Could not save this rule. Check the active account and try again after sync.')
    } finally {
      setSaving(false)
    }
  }
  return (
    <details className="draft-quality">
      <summary>
        <span data-level={report.confidence}>{report.confidence} evidence match</span>
        {report.findings.length > 0 && (
          <>
            {' '}
            · {report.matched}/{report.findings.length} passages
          </>
        )}
        {report.confidence !== 'Strong' && ' · Review needed'}
      </summary>
      <p>
        Compares wording, numbers and links with the attached excerpts. Check meaning, dates and
        exceptions before sending.
      </p>
      {report.gaps.map((gap) => (
        <p className="quality-alert" key={gap}>
          {gap}
        </p>
      ))}
      {report.findings.map((item, i) => (
        <div key={i} className="quality-passage">
          <div>{item.statement}</div>
          {item.warning && <strong className="quality-alert">{item.warning}</strong>}
          {item.match && cite(item.match)}
          {item.alternative && cite(item.alternative)}
        </div>
      ))}
      {accountId && (
        <details>
          <summary>Remember a correction</summary>
          <p>
            Write a reusable rule for this account. Leave out personal details and secrets. Only the text
            below is added to local knowledge.
          </p>
          <Voice field="reusable rule" disabled={saving} />
          <textarea
            data-voice="reusable rule"
            aria-label="Reusable rule"
            placeholder="When a customer asks about…"
            rows={3}
            value={rule}
            disabled={saving}
            maxLength={1800}
            onChange={(e) => {
              setRule(e.target.value)
              setStatus('')
            }}
          />
          <button type="button" disabled={saving || !rule.trim()} onClick={remember}>
            {saving ? 'Saving…' : 'Save as local guide'}
          </button>
          <p role="status">{status}</p>
        </details>
      )}
    </details>
  )
}
