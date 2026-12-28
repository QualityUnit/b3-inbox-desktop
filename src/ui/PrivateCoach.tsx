import React, { useState } from 'react'
import type { Guide, Settings } from '../types'
import type { GuideDrafts } from './GuideEditor'
import { agentName } from './providers'
import { Voice } from './PromptTools'
import { Bub } from './Bub'
const Markdown = React.lazy(() => import('./AnswerMarkdown'))
export function PrivateCoach({
  account,
  provider,
  guide,
  drafts,
  apply,
}: {
  account: string
  provider: Settings['provider']
  guide: Guide
  drafts: GuideDrafts
  apply: (v: string) => void
}) {
  const [request, type] = useState(''),
    [busy, wait] = useState(false),
    [error, warn] = useState('')
  const [reply, show] = useState<{ original: string; answer: string; proposal?: string }>()
  const current = () => drafts.get(guide.id)?.body ?? guide.body
  async function ask() {
    const original = current()
    if (busy || !request.trim()) return
    if (original.length > 24000) {
      warn('AI editing supports guides up to 24,000 characters.')
      return
    }
    wait(true)
    warn('')
    show(undefined)
    try {
      const r = await window.inbox.reviseGuide(
        account,
        { document: original, request, discussion: [] },
        provider,
      )
      show({ ...r, original })
    } catch (e) {
      warn(String(e))
    } finally {
      wait(false)
    }
  }
  return (
    <div className="libraryChat privateCoach">
      <div className="line">
        <Bub pose="search" />
        <b>{agentName[provider]}</b>
      </div>
      <small>
        {provider === 'demo'
          ? 'Connect an AI agent in Settings.'
          : 'Only when you ask, this guide including unsaved edits and your instruction go to ' +
            agentName[provider] +
            '.'}
      </small>
      <div className="scroll" aria-live="polite">
        {busy && 'Preparing a response…'}
        {reply && (
          <React.Suspense fallback="Loading…">
            <Markdown text={reply.answer} docs={[]} sources={[]} open={() => {}} />
            {reply.proposal && (
              <>
                <h4>Proposed guide</h4>
                <Markdown text={reply.proposal} docs={[]} sources={[]} open={() => {}} />
                <div className="line">
                  <button
                    className="primary"
                    onClick={() => {
                      if (current() !== reply.original) {
                        warn('Guide changed. Ask again for an updated edit.')
                        return
                      }
                      apply(reply.proposal!)
                      show(undefined)
                      warn('')
                      type('')
                    }}
                  >
                    Apply to draft
                  </button>
                  <button
                    onClick={() => {
                      show(undefined)
                      warn('')
                    }}
                  >
                    Discard
                  </button>
                </div>
              </>
            )}
          </React.Suspense>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      <textarea
        aria-label="Private guide instruction"
        data-voice="private guide instruction"
        placeholder="Ask about this guide or describe an edit…"
        maxLength={2000}
        disabled={busy}
        value={request}
        onChange={(e) => type(e.target.value)}
      />
      <div className="promptExtras">
        <Voice field="private guide instruction" disabled={busy} />
        <button
          className="primary"
          disabled={busy || !request.trim() || provider === 'demo'}
          onClick={ask}
        >
          Ask {agentName[provider]}
        </button>
      </div>
    </div>
  )
}
