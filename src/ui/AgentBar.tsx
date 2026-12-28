import { useEffect, useRef, useState } from 'react'
import { Check, ChevronUp, Eye, Gauge, HardDrive, Radio, Settings2 } from 'lucide-react'
import { agentName, type Provider } from './providers'
import type { Snapshot, Settings } from '../types'
import { Bub } from './Bub'
import './agentBar.css'

const images = import.meta.glob<string>('./assets/providers/*.png', {
  eager: true,
  query: '?url',
  import: 'default',
})
export function Mark({ id }: { id: Settings['provider'] }) {
  return id === 'demo' ? (
    <Bub pose="wand" />
  ) : (
    <img alt="" src={images['./assets/providers/' + id + '.png']} draggable={false} />
  )
}
export function AgentBar({
  state,
  busy,
  usage,
  settings,
  change,
}: {
  state: Snapshot
  busy: boolean
  usage: () => void
  settings: () => void
  change: (id: Provider) => Promise<void>
}) {
  const s = state.settings
  const demo = s.mode === 'demo'
  const status = demo ? 'Local demo' : s.liveWrites ? 'Live · Manual sending enabled' : 'Read only'
  const Status = demo ? HardDrive : s.liveWrites ? Radio : Eye
  const [open, show] = useState(false)
  const [choices, list] = useState<Provider[]>()
  const [selected, select] = useState<Provider>()
  const [error, warn] = useState('')
  const [checking, check] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const title = 'AI provider · ' + agentName[s.provider]
  useEffect(() => {
    if (!open) return
    let active = true
    if (!demo)
      void window.inbox.providerChoices(state.accountId).then(
        (ids) => {
          if (active) list(ids)
        },
        (e) => {
          if (active) warn(String(e.message))
        },
      )
    function outside(e: PointerEvent) {
      if (!box.current?.contains(e.target as Node)) show(false)
    }
    function escape(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        show(false)
        trigger.current?.focus()
      }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      active = false
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [open, demo, state.accountId])
  async function apply(id: Provider) {
    check(true)
    warn('')
    try {
      await change(id)
      show(false)
      trigger.current?.focus()
    } catch (e) {
      warn(e instanceof Error ? e.message : String(e))
      show(true)
    } finally {
      check(false)
    }
  }
  return (
    <div className="agentBar">
      <div
        ref={box}
        className="agentPicker"
        onBlur={(e) => {
          if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) show(false)
        }}
      >
        <button
          className="icon agentToggle"
          type="button"
          ref={trigger}
          title={title}
          aria-label={title}
          aria-expanded={open}
          aria-haspopup="dialog"
          disabled={busy || checking}
          onClick={() => {
            select(undefined)
            warn('')
            list(undefined)
            show(!open)
          }}
        >
          <Mark id={s.provider} />
          <ChevronUp />
        </button>
        {open && (
          <div className="agentChoices" role="dialog" aria-label="Choose AI provider">
            <strong>AI provider</strong>
            {demo ? (
              <p>Connect a help desk to use your own AI agent.</p>
            ) : (
              <>
                {!choices && !error && <p>Finding local agents…</p>}
                {choices &&
                  [s.provider, ...choices.filter((p) => p !== s.provider)].map((id) => (
                    <button
                      key={id}
                      disabled={checking || id === s.provider || id === 'demo'}
                      aria-pressed={id === (selected ?? s.provider)}
                      onClick={() => {
                        if (id !== 'demo') select(id)
                        warn('')
                      }}
                    >
                      <Mark id={id} />
                      {agentName[id]}
                      {id === s.provider && <Check className="right" />}
                    </button>
                  ))}
                {choices && !choices.some((id) => id !== s.provider) && (
                  <p>No other available agents.</p>
                )}
                {selected && (
                  <>
                    <p>
                      {agentName[selected]} will handle future AI tasks for this account, including{' '}
                      {s.autoDraft !== false && s.target ? 'automatic drafts and ' : ''}knowledge
                      searches. Existing drafts stay here.
                    </p>
                    <button
                      className="primary"
                      disabled={checking || busy}
                      onClick={() => void apply(selected)}
                    >
                      {checking ? 'Checking agent…' : 'Use ' + agentName[selected]}
                    </button>
                  </>
                )}
              </>
            )}
            {error && <p role="alert">{error}</p>}
            <button
              className="agentConfig"
              disabled={checking || busy}
              onClick={() => {
                show(false)
                settings()
              }}
            >
              <Settings2 />
              Provider settings
            </button>
          </div>
        )}
      </div>
      <span
        role="status"
        tabIndex={0}
        aria-label={status}
        title={status}
        className={'agentStatus ' + (!demo && s.liveWrites ? 'isLive' : '')}
      >
        <Status />
      </span>
      <button className="icon" aria-label="Usage" title="Usage" disabled={busy} onClick={usage}>
        <Gauge />
      </button>
      <button className="icon" aria-label="Settings" title="Settings" disabled={busy} onClick={settings}>
        <Settings2 />
      </button>
    </div>
  )
}
