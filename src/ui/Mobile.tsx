import { Bub } from './Bub'
import { useEffect, useState } from 'react'
import { Smartphone } from 'lucide-react'
import type { Snapshot, Api } from '../types'
export function Mobile({ state, standalone = false }: { state: Snapshot; standalone?: boolean }) {
  const [status, update] = useState<Awaited<ReturnType<Api['phoneStatus']>>>()
  const [selected, pick] = useState<Record<string, number>>({})
  const [connection, choose] = useState<'native' | 'browser' | 'relay'>(
    standalone ? 'native' : 'browser',
  )
  const [actions, allow] = useState<string[]>([])
  const mode = status?.direct
    ? status.appOnly && connection === 'browser'
      ? 'native'
      : connection
    : 'relay'
  const [qr, display] = useState('')
  const [error, warn] = useState('')
  const [busy, working] = useState(false)
  const [expires, expire] = useState(0)
  const [seconds, countdown] = useState(0)
  const rotating = !!qr && mode !== 'browser'
  useEffect(() => {
    if (!rotating) return
    let alive = true
    let timer: ReturnType<typeof setTimeout>
    async function refreshCode() {
      try {
        const code = await window.inbox.phoneCode()
        if (!alive) return
        if (!code) {
          display('')
          const next = await window.inbox.phoneStatus()
          if (alive) update(next)
          return
        }
        display(code.image)
        function tick() {
          if (!alive || !code) return
          const left = code.expires - Date.now()
          countdown(Math.max(0, Math.ceil(left / 1000)))
          timer = setTimeout(left > 0 ? tick : refreshCode, Math.max(0, Math.min(1000, left)))
        }
        tick()
      } catch {
        if (alive) {
          display('')
          warn('Could not refresh the QR code. Create a new code and try again.')
        }
      }
    }
    void refreshCode()
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [rotating, expires])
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
          if (!current || current.pending || current.connected || Date.now() >= expires) display('')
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
  const body = (
    <>
      {status === undefined ? (
        <p role="status">Checking phone access…</p>
      ) : !status ? (
        <p>
          Phone review is off. Ask your administrator to enable a mobile relay or private HTTPS on this
          computer. No drafts are shared.
        </p>
      ) : (
        <>
          <p>
            <strong>{account?.label ?? state.settings.mode}</strong> · Up to ten replies for 15 minutes.
            Keep this computer awake.
          </p>
          {(qr || status.pending || status.connected) && (
            <p>
              Connection address ·{' '}
              {status.pending || status.connected || mode !== 'relay' ? status.origin : status.relay}
            </p>
          )}
          {(status.pending || status.connected || qr) && (
            <p>
              {status.grants.length ? 'Allowed actions · ' + status.grants.join(', ') : 'Read only'}
              {status.grants.includes('send') && state.settings.mode !== 'demo'
                ? ' · Can send real replies to customers.'
                : ''}
            </p>
          )}
          {status.verifying ? (
            <p role="status">Verify your passkey on your phone to continue.</p>
          ) : status.pending ? (
            <>
              <p>
                Match all six digits on your phone · <strong>{status.pending}</strong>. If they differ,
                revoke access.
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
                {mode === 'browser'
                  ? 'Scan with your phone camera and open the link.'
                  : 'In b3.inbox on your phone, tap Unlock & scan. Scan this code, check the address above and tap Connect.'}{' '}
                Match all six digits here before allowing access. Finish within two minutes. Keep this
                code private.
              </p>
              {rotating && (
                <p className="qrTime">
                  QR refreshes every 10 seconds · {seconds}s left
                  <br />
                  If it changes before you connect, scan the new code.
                </p>
              )}
              <img width={256} height={256} src={qr} alt="Single-use phone pairing code" />
            </>
          ) : (
            <>
              <label>
                1 · Choose how to connect
                <select
                  aria-label="Phone connection"
                  disabled={busy}
                  value={mode}
                  onChange={(e) => {
                    choose(e.target.value as typeof connection)
                    allow([])
                  }}
                >
                  {status.direct && !status.appOnly && (
                    <option value="browser">Browser · read only</option>
                  )}
                  {status.direct && <option value="native">Mobile app · private HTTPS</option>}
                  {status.relay && <option value="relay">Mobile app · encrypted relay</option>}
                </select>
              </label>
              <p>
                {mode === 'browser'
                  ? 'Use your phone camera. No app needed. You can only read drafts.'
                  : 'Open b3.inbox on your phone. You’ll need biometrics and camera access. Leave permissions unchecked for read-only access.'}
              </p>
              {mode !== 'browser' && (
                <>
                  <p>Optional permissions for this session</p>
                  {Object.entries({
                    calls: 'Call teammates, view screens and use approved control',
                    schedule: 'Post meetings to General (paid plan)',
                    chat: 'Ask AI to revise',
                    edit: 'Edit replies',
                    approve: 'Approve shared drafts',
                    send: 'Send replies, including batches',
                  }).map(
                    ([id, label]) =>
                      status.allowed.includes(id) &&
                      (id !== 'schedule' || actions.includes('calls')) && (
                        <label className="line" key={id}>
                          <input
                            type="checkbox"
                            disabled={busy}
                            checked={actions.includes(id)}
                            onChange={(e) =>
                              allow(
                                e.target.checked
                                  ? [...actions, id]
                                  : actions.filter(
                                      (a) => a !== id && !(id === 'calls' && a === 'schedule'),
                                    ),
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
              <p>
                <strong>
                  2 · {actions.includes('calls') ? 'Choose drafts (optional)' : 'Choose drafts'}
                </strong>{' '}
                · {selection.length} of 10 selected
              </p>
              {!drafts.length && !actions.includes('calls') && (
                <p>Open a ticket in Inbox and prepare a reply first. Then return here to share it.</p>
              )}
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
                disabled={
                  (!selection.length && (mode === 'browser' || !actions.includes('calls'))) || busy
                }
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
                3 · Create {mode === 'browser' ? 'browser' : 'mobile app'} QR code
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
            {status.pending || status.connected || qr ? 'Revoke access' : 'Cancel any earlier code'}
          </button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </>
  )
  if (standalone) return <div className="phoneSetup">{body}</div>
  return (
    <details className="protection" open={!!status?.connected || !!status?.pending || !!qr || undefined}>
      <summary>
        <Bub pose="phone" />
        Phone review {status?.connected ? '· Connected' : ''}
      </summary>
      {body}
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
  if (!active)
    return (
      <button className="nav" onClick={open}>
        <Smartphone />
        Connect phone
      </button>
    )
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
