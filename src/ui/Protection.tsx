import { Mobile } from './Mobile'
import { useEffect, useState } from 'react'
import type { Snapshot } from '../types'

export function Protection({
  state,
  refresh,
  dept,
}: {
  state: Snapshot
  refresh: () => Promise<void>
  dept: string
}) {
  const s = state.security
  const [pin, setPin] = useState(s?.pinned || '')
  const [signed, setSigned] = useState('')
  const [notice, report] = useState('')
  if (!s) return null
  return (
    <section className="protection">
      <strong>Encrypted on this computer</strong>
      <p>
        {s.locked
          ? 'Sharing and AI access are locked. Ask for updated device approval.'
          : s.company
            ? s.company +
              ' · Policy ' +
              s.epoch +
              ' · Valid until ' +
              new Date(s.validUntil!).toLocaleString()
            : 'No company enrolled. Sharing is off by default.'}
      </p>
      {s.company && (
        <p>
          Providers · {s.providers.join(', ') || 'None'}
          <br />
          Sync · {s.modes.join(', ') || 'Local only'}
          {s.required && ' · Coordinator required for sending'}
        </p>
      )}
      <Mobile state={state} />
      <details open={!s.company}>
        <summary>Device enrollment and policy</summary>
        <p>
          Send this public device record to your administrator. Verify the device ID separately. Private
          keys stay on this computer.
        </p>
        <textarea
          readOnly
          aria-label="Public device record"
          value={JSON.stringify(s.device)}
          onFocus={(e) => e.target.select()}
        />
        <label>
          Scope for administrator
          <input
            readOnly
            value={JSON.stringify([state.settings.mode, state.settings.host, dept.trim()])}
            onFocus={(e) => e.target.select()}
          />
        </label>
        {s.managed ? (
          <p>Your administrator manages the policy file.</p>
        ) : (
          <>
            <p>
              Confirm the signing key independently before enrolling. Enrollment pins this company for
              the whole desktop profile.
            </p>
            <label>
              Company public signing key
              <input value={pin} readOnly={!!s.pinned} onChange={(e) => setPin(e.target.value)} />
            </label>
            <label>
              Signed policy
              <textarea
                value={signed}
                onChange={(e) => setSigned(e.target.value)}
                placeholder="Paste policy.jws"
              />
            </label>
            <button
              type="button"
              disabled={!pin.trim() || !signed.trim()}
              onClick={async () => {
                try {
                  await window.inbox.installPolicy(pin, signed)
                  setSigned('')
                  await refresh()
                  report('Policy installed.')
                } catch {
                  report(
                    'Could not verify the policy. Check the signing key, device approval and version.',
                  )
                }
              }}
            >
              Verify and apply policy
            </button>
          </>
        )}
        {notice && <p role="status">{notice}</p>}
      </details>
    </section>
  )
}

export function Guidance({ state }: { state: Snapshot }) {
  const [name, setName] = useState('')
  const [company, choose] = useState(false)
  const [canPublish, allow] = useState(false)
  useEffect(() => {
    let current = true
    allow(false)
    if (state.team.url)
      void window.inbox
        .knowledgeAccess(state.accountId, company)
        .then((a) => {
          if (current) allow(a.role === 'publisher')
        })
        .catch(() => {})
    return () => {
      current = false
    }
  }, [company, state.accountId, state.security?.epoch, state.team.url])
  const [body, edit] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, working] = useState(false)
  const [reviewed, setReviewed] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const run = async (action: 'read' | 'publish' | 'use' | 'forget') => {
    working(true)
    try {
      const result = await window.inbox.guidance(
        state.accountId,
        name,
        company,
        action === 'read' ? undefined : body,
        action,
      )
      if (action === 'read') {
        edit(result)
        setLoaded(true)
        setReviewed(false)
      }
      setNotice(
        {
          read: 'Review the text before enabling it for AI.',
          publish: 'Published. Share the name with your team.',
          use: 'Enabled for future drafts.',
          forget: 'Removed from local guidance.',
        }[action],
      )
    } catch (e) {
      setNotice(String(e))
    } finally {
      working(false)
    }
  }
  return (
    <details className="protection">
      <summary>Encrypted knowledge and skills</summary>
      <p>
        Use a unique versioned name such as refunds-v1. Publications are immutable. Never include
        customer details.
      </p>
      <label>
        Name
        <input
          value={name}
          onChange={(e) => {
            setName(e.target.value)
            setLoaded(false)
            setReviewed(false)
            edit('')
          }}
        />
      </label>
      <label>
        Audience
        <select
          value={company ? 'company' : 'department'}
          onChange={(e) => {
            choose(e.target.value === 'company')
            edit('')
            setLoaded(false)
            setReviewed(false)
          }}
        >
          <option value="department">Selected team</option>
          <option value="company">Company · all approved devices</option>
        </select>
      </label>
      <label>
        Guidance
        <textarea
          value={body}
          rows={5}
          onChange={(e) => {
            edit(e.target.value)
            setLoaded(false)
            setReviewed(false)
          }}
        />
      </label>
      <label className="line">
        <input type="checkbox" checked={reviewed} onChange={(e) => setReviewed(e.target.checked)} />I
        reviewed this text and approve its use.
      </label>
      <div className="line">
        <button type="button" disabled={!name || busy} onClick={() => run('read')}>
          Fetch
        </button>
        <button
          type="button"
          disabled={!reviewed || !name || !body || busy || (!loaded && !canPublish)}
          onClick={() => run(loaded ? 'use' : 'publish')}
        >
          {loaded ? 'Enable for AI' : 'Publish'}
        </button>
        <button type="button" disabled={!name || busy} onClick={() => run('forget')}>
          Forget locally
        </button>
      </div>
      {notice && <p role="status">{notice}</p>}
    </details>
  )
}
