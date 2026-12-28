import { Bub } from './Bub'
import { useEffect, useState } from 'react'
import { Smartphone } from 'lucide-react'
import type { Snapshot, Api } from '../types'
export function Mobile({ state }: { state: Snapshot }) {
  const [status, update] = useState<Awaited<ReturnType<Api['phoneStatus']>>>()
  const [selected, pick] = useState<Record<string, number>>({})
  const [connection, choose] = useState<'native' | 'browser' | 'relay'>('browser')
  const [actions, allow] = useState<string[]>([])
  const mode = status?.direct ? connection : 'relay'
  const [qr, display] = useState('')
  const [error, warn] = useState('')
  const [busy, working] = useState(false)
  const [expires, expire] = useState(0)
  const account = state.projects
    .find((p) => p.id === state.projectId)
    ?.accounts.find((a) => a.id === state.accountId)
  const drafts = state.items.filter((t) => t.draft?.body && ['ready', 'review'].includes(t.status))
  const selection = drafts
    .filter((t) => selected[t.id] === t.version)
    .map(({ id, version }) => ({ id, version }))
  useEffect(() => {
    let alive = true
    async function refresh() {
      try {
        const current = await window.inbox.phoneStatus()
        if (alive) {
          update(current)
          if (current?.pending || current?.connected || Date.now() >= expires) display('')
        }
      } catch {
        if (alive) {
          update(null)
          display('')
          warn('Cannot check the phone connection.')
        }
      }
    }
    void refresh()
    const timer = setInterval(refresh, 1800)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [expires])
  async function perform(task: () => Promise<void>) {
    working(true)
    warn('')
    try {
      await task()
      update(await window.inbox.phoneStatus())
    } catch {
      warn('Could not update this connection. Check the selected versions, policy and pairing code.')
    } finally {
      working(false)
    }
  }
  return (
    <details className="protection" open={!!status?.connected || !!status?.pending || !!qr || undefined}>
      <summary>
        <Bub pose="phone" />
        Phone review {status?.connected ? '· Connected' : ''}
      </summary>
      {!status ? (
        <p>Off. Configure private HTTPS or a mobile relay and check your company policy.</p>
      ) : (
        <>
          <p>
            {status.pending || status.connected
              ? status.origin
              : mode === 'relay'
                ? status.relay
                : status.origin}{' '}
            <br />
            <strong>{account?.label ?? state.settings.mode}</strong> · Up to ten replies for 15 minutes.
            Keep this computer awake.
          </p>
          {(status.pending || status.connected || qr) && (
            <p>
              {status.grants.length ? 'Allowed actions · ' + status.grants.join(', ') : 'Read only'}
              {status.grants.includes('send') && state.settings.mode !== 'demo'
                ? ' · Can send real replies to customers.'
                : ''}
            </p>
          )}
          {status.pending ? (
            <>
              <p>
                Confirm only if your phone displays <strong>{status.pending}</strong>.
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  perform(async () => {
                    await window.inbox.phoneApprove(status.pending!)
                    display('')
                  })
                }
              >
                Codes match · Allow access
              </button>
            </>
          ) : status.connected ? (
            <p>One phone is connected. Revoke access to change permissions.</p>
          ) : qr ? (
            <>
              <p>
                {mode === 'browser' ? 'Scan with your phone camera' : 'Scan in the b3.inbox mobile app'}{' '}
                within two minutes. Keep this code private.
              </p>
              <img width={256} height={256} src={qr} alt="Single-use phone pairing code" />
            </>
          ) : (
            <>
              <label>
                Connection
                <select
                  aria-label="Phone connection"
                  disabled={busy}
                  value={mode}
                  onChange={(e) => {
                    choose(e.target.value as typeof connection)
                    allow([])
                  }}
                >
                  {status.direct && <option value="browser">Browser · read only</option>}
                  {status.direct && <option value="native">Mobile app · private HTTPS</option>}
                  {status.relay && <option value="relay">Mobile app · encrypted relay</option>}
                </select>
              </label>
              {mode !== 'browser' && (
                <>
                  <p>Optional permissions for this session</p>
                  {Object.entries({
                    chat: 'Ask AI to revise',
                    edit: 'Edit replies',
                    approve: 'Approve shared drafts',
                    send: 'Send replies, including batches',
                  }).map(
                    ([id, label]) =>
                      status.allowed.includes(id) && (
                        <label className="line" key={id}>
                          <input
                            type="checkbox"
                            disabled={busy}
                            checked={actions.includes(id)}
                            onChange={(e) =>
                              allow(
                                e.target.checked ? [...actions, id] : actions.filter((a) => a !== id),
                              )
                            }
                          />
                          {label}
                        </label>
                      ),
                  )}
                  {actions.includes('send') && (
                    <p role="alert">
                      {state.settings.mode === 'demo'
                        ? 'Demo only.'
                        : 'Live sending requires account write access. The paired phone can send to customers without another desktop confirmation.'}
                    </p>
                  )}
                </>
              )}
              <p>Share selected drafts</p>
              <div style={{ maxHeight: 180, overflowY: 'auto' }}>
                {drafts.map((t) => (
                  <label key={t.id} className="line">
                    <input
                      type="checkbox"
                      checked={selected[t.id] === t.version}
                      disabled={busy || (selection.length >= 10 && selected[t.id] !== t.version)}
                      onChange={(e) => pick({ ...selected, [t.id]: e.target.checked ? t.version : -1 })}
                    />
                    {t.subject}
                  </label>
                ))}
              </div>
              <button
                type="button"
                disabled={!selection.length || busy}
                onClick={() =>
                  perform(async () => {
                    const image = await window.inbox.phonePair(
                      state.accountId,
                      selection,
                      mode,
                      mode === 'browser' ? [] : actions,
                    )
                    expire(Date.now() + 120000)
                    allow([])
                    display(image)
                  })
                }
              >
                Pair phone · {selection.length} of 10 drafts
              </button>
            </>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              perform(async () => {
                await window.inbox.phoneRevoke()
                display('')
                allow([])
                pick({})
              })
            }
          >
            Revoke access
          </button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </details>
  )
}

// Keep revocation available even after the pairing dialog closes.
export function PhoneIndicator({ open }: { open: () => void }) {
  const [active, setActive] = useState<'connected' | 'pending' | 'unknown'>()
  useEffect(() => {
    let mounted = true
    async function poll() {
      try {
        const next = await window.inbox.phoneStatus()
        if (mounted) setActive(next?.connected ? 'connected' : next?.pending ? 'pending' : undefined)
      } catch {
        if (mounted) setActive((previous) => (previous ? 'unknown' : undefined))
      }
    }
    void poll()
    const timer = setInterval(poll, 2300)
    return () => {
      mounted = false
      clearInterval(timer)
    }
  }, [])
  if (!active) return null
  if (active === 'pending')
    return (
      <button className="nav" onClick={open}>
        <Smartphone />
        Check phone code
      </button>
    )
  return (
    <button
      className="nav on"
      onClick={async () => {
        try {
          await window.inbox.phoneRevoke()
          setActive(undefined)
        } catch {
          setActive('unknown')
        }
      }}
    >
      <Smartphone />
      {active === 'unknown' ? 'Retry phone revoke' : 'Disconnect phone'}
    </button>
  )
}
