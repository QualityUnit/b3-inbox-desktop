import { Mobile } from './Mobile'
import { useEffect, useState, useRef } from 'react'
import { Download, FileUp, ShieldCheck } from 'lucide-react'
import type { Snapshot } from '../types'

const keyFormat = /^MCowBQYDK2VwAyEA[A-Za-z0-9_-]{43}$/
const policyFormat = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{86}$/

function EnrollmentFile({
  kind,
  change,
  report,
}: {
  kind: 'pub' | 'jws'
  change: (text: string) => void
  report: (text: string) => void
}) {
  const ref = useRef<HTMLInputElement>(null)
  const isKey = kind === 'pub'
  const name = isKey ? 'company.pub' : 'policy.jws'
  const [busy, working] = useState(false)
  return (
    <>
      <input
        ref={ref}
        type="file"
        hidden
        accept={'.' + kind}
        aria-label={'Select ' + name}
        onChange={async (e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (!file) return
          working(true)
          change('')
          try {
            if (
              !file.name.toLowerCase().endsWith('.' + kind) ||
              !file.size ||
              file.size > (isKey ? 256 : 5_000_000)
            )
              throw Error()
            const text = (await file.text()).trim()
            if (!(isKey ? keyFormat : policyFormat).test(text)) throw Error()
            change(text)
            report(name + ' loaded. Review before applying.')
          } catch {
            report('Select a valid ' + name + ' from your administrator.')
          } finally {
            working(false)
          }
        }}
      />
      <button className="link" type="button" disabled={busy} onClick={() => ref.current?.click()}>
        <FileUp />
        Load {name}
      </button>
    </>
  )
}

export function Protection({
  state,
  refresh,
  dept,
  enrollmentOnly,
}: {
  enrollmentOnly?: boolean
  state: Snapshot
  refresh: () => Promise<void>
  dept: string
}) {
  const s = state.security
  const [pin, setPin] = useState(s?.pinned || '')
  const [signed, setSigned] = useState('')
  const [confirmed, confirm] = useState(false)
  const [applying, apply] = useState(false)
  const [notice, report] = useState('')
  const updatePin = (value: string) => {
    setPin(value)
    confirm(false)
    report('')
  }
  if (!s) return null
  return (
    <section className="protection">
      {!enrollmentOnly && (
        <>
          <strong>
            {s.locked
              ? 'Device approval needed'
              : s.company
                ? 'Device approved'
                : 'Encrypted on this computer'}
          </strong>
          <Mobile state={state} />
        </>
      )}
      <details>
        <summary>
          {enrollmentOnly ? 'Import administrator approval' : 'Manual device approval'}
        </summary>
        <p>
          Send your device file to your administrator for {state.settings.host}
          {dept ? ' · ' + dept : ''}. Verify your device together before continuing.
        </p>
        <button
          type="button"
          className="link"
          onClick={async () => {
            try {
              if (await window.inbox.exportDevice()) report('Public device record saved.')
            } catch {
              report('Choose a new file name in a writable folder.')
            }
          }}
        >
          <Download />
          Save public device record
        </button>
        <details>
          <summary>Administrator details</summary>
          <code>{s.device.id}</code>
          <p>
            <code>{JSON.stringify([state.settings.mode, state.settings.host, dept.trim()])}</code>
          </p>
        </details>
        {s.managed ? (
          <p>Your administrator manages the policy file.</p>
        ) : (
          <>
            {!s.pinned && <EnrollmentFile kind="pub" change={updatePin} report={report} />}
            {!s.pinned && pin && (
              <p>
                Check this key with your administrator before approving this workspace.
                <br />
                <code>{pin}</code>
              </p>
            )}
            {!s.pinned && pin && (
              <label className="line orgConsent">
                <input
                  type="checkbox"
                  checked={confirmed}
                  disabled={!keyFormat.test(pin.trim())}
                  onChange={(e) => confirm(e.target.checked)}
                />
                I verified this key with my administrator through a separate channel.
              </label>
            )}
            <EnrollmentFile kind="jws" change={setSigned} report={report} />
            <button
              type="button"
              disabled={
                applying ||
                (!s.pinned && (!confirmed || !keyFormat.test(pin.trim()))) ||
                !policyFormat.test(signed.trim())
              }
              onClick={async () => {
                try {
                  apply(true)
                  await window.inbox.installPolicy(s.pinned || pin, signed)
                  setSigned('')
                  await refresh()
                  report('Policy installed.')
                } catch {
                  report(
                    'Could not verify the policy. Check the signing key, device approval and version.',
                  )
                } finally {
                  apply(false)
                }
              }}
            >
              <ShieldCheck /> Verify and apply policy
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
        Open the latest version by name. To edit an existing guide, use Share &amp; review in Knowledge.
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
