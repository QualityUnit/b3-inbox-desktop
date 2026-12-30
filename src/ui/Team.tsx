import { OrganizationButton } from './Organization'
import { departmentName } from '../core/departments'
import { DepartmentField } from './DepartmentField'
import { RepoLogin } from './RepoLogin'
import { Protection, Guidance } from './Protection'
import { useState } from 'react'
import { accountName, scopeName, scopePlural } from './desks'
import { ShieldCheck, Users } from 'lucide-react'
import type { Snapshot } from '../types'

export function DraftPrivacy({ state }: { state: Snapshot }) {
  const { url, department, error } = state.team
  if (state.workspaceId) {
    const shared = state.team.sharing
    return (
      <div className="draft-privacy">
        <ShieldCheck aria-hidden="true" />
        <div>
          <strong>
            {!url
              ? 'Local data only'
              : error
                ? 'Sync interrupted'
                : departmentName(state.departmentNames, department)}
          </strong>
          {shared?.drafts ? 'Unsent drafts sync with this department.' : 'Drafts stay on this computer.'}{' '}
          {shared?.knowledge ? 'Reviewed knowledge is enabled.' : 'Knowledge sharing is off.'}
        </div>
      </div>
    )
  }
  if (state.team.mode === 'github')
    return <p>Only reviewed knowledge is shared through {url}. Replies stay local.</p>
  if (state.team.mode === 'mesh')
    return (
      <p>
        Direct peers · {state.team.peers || 'Offline'} · Draft review only. Shared sending is disabled.
      </p>
    )
  const Icon = url ? Users : ShieldCheck
  return (
    <div className="draft-privacy">
      <Icon aria-hidden="true" />
      <div>
        <strong>
          {url ? 'Team drafts · ' + (error ? 'Sync interrupted' : 'Sharing on') : 'Personal · Free'}
        </strong>
        {url ? (
          <>
            Saved replies for <b>{departmentName(state.departmentNames, department)}</b> sync with {url}.
            Other {scopePlural(state.settings.mode)} keep drafts on this computer.
          </>
        ) : (
          <>
            b3.inbox stores drafts on this computer. Team sharing is off. Your helpdesk and AI provider
            still process the data you send them.
          </>
        )}
      </div>
    </div>
  )
}

export function TeamSettings({
  state,
  refresh,
  close,
  back,
}: {
  back: () => void
  state: Snapshot
  refresh: () => Promise<void>
  close: () => void
}) {
  const scope = scopeName(state.settings.mode)
  const { team, accountId } = state
  const [mode, chooseMode] = useState(team.mode ?? state.security?.modes[0] ?? 'peer')
  const [separate, split] = useState(!!team.github)
  const [repo, setRepo] = useState(team.github || '')
  const [repoToken, setRepoToken] = useState('')
  const github = mode === 'github',
    mesh = mode === 'mesh',
    bucket = mode === 's3',
    pinned = mode === 'peer' || mode === 'node'
  const endpoints = state.security?.endpoints.filter((e) => e.mode === mode) ?? []
  const [pin, setPin] = useState('')
  const [url, setUrl] = useState(team.url)
  const [department, setDept] = useState(
    team.department || (state.settings.mode === 'outlook' ? 'INBOX' : state.settings.department),
  )
  const [token, setToken] = useState('')
  const [consent, setConsent] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  if (state.settings.mode === 'demo')
    return (
      <div className="scroll prefs">
        <button type="button" className="link" onClick={back}>
          ← Overview
        </button>
        <Protection state={state} refresh={refresh} dept="" />
        <p>Connect a live account to share drafts and guidance.</p>
      </div>
    )
  const connected = !!team.url
  if (state.workspaceId && !connected)
    return (
      <div className="scroll prefs">
        <button type="button" className="link" onClick={back}>
          ← Overview
        </button>
        <DraftPrivacy state={state} />
        <p>Choose an assigned department and what to share in your organization.</p>
        <OrganizationButton />
        <Protection state={state} refresh={refresh} dept={department} />
      </div>
    )
  const scoped = state.items.filter(
    (item) =>
      item.department === department.trim() &&
      ['queued', 'ready', 'review', 'failed'].includes(item.status),
  )
  const count = scoped.filter((item) => item.draft?.body.trim()).length
  return (
    <form
      noValidate={connected}
      onSubmit={async (e) => {
        e.preventDefault()
        if (!consent || busy) return
        setError('')
        setBusy(true)
        try {
          await window.inbox.setTeam(accountId, connected ? '' : url, department, token, {
            mode,
            pin: pinned ? pin.trim() : undefined,
            github: separate && !github ? { url: repo.trim(), token: repoToken } : undefined,
          })
          await refresh()
          close()
        } catch (e) {
          setError(String(e))
        } finally {
          setBusy(false)
        }
      }}
    >
      <div className="scroll prefs">
        <button type="button" className="link" onClick={back}>
          ← Overview
        </button>
        <Protection state={state} refresh={refresh} dept={department} />
        <DraftPrivacy state={state} />
        {(!connected || team.mode === 'cloud') && <OrganizationButton />}
        {connected && team.mode === 'cloud' && team.sharing?.knowledge !== false && (
          <div className="notice">
            <label className="line">
              <input
                type="checkbox"
                checked={!!team.vectors}
                disabled={busy}
                onChange={async (e) => {
                  const enabled = e.target.checked
                  setBusy(true)
                  setError('')
                  try {
                    await window.inbox.shareVectors(accountId, enabled)
                    await refresh()
                  } catch (e) {
                    setError(String(e))
                  } finally {
                    setBusy(false)
                  }
                }}
              />
              Reuse encrypted vectors in {departmentName(state.departmentNames, team.department)}
            </label>
            <p>
              For matching department views, publishers share numeric representations of ticket and guide
              text. These can reveal sensitive patterns. Turning this off stops future transfers on this
              device. Existing encrypted copies remain.
            </p>
          </div>
        )}
        {connected && (github || team.github) && (
          <details className="protection">
            <summary>Renew GitHub access</summary>
            <p>Update access to {team.github || team.url} without removing drafts.</p>
            <RepoLogin value={repoToken} change={setRepoToken} />
            <button
              type="button"
              disabled={busy || !repoToken}
              onClick={async () => {
                setBusy(true)
                setError('')
                try {
                  await window.inbox.reconnectRepo(accountId, team.github || team.url, repoToken)
                  await refresh()
                  close()
                } catch (e) {
                  setError(String(e))
                } finally {
                  setBusy(false)
                }
              }}
            >
              Update access
            </button>
          </details>
        )}
        {connected && team.sharing?.knowledge !== false && !state.security?.locked && (
          <Guidance state={state} />
        )}
        {!state.workspaceId && (
          <>
            <label>
              Synchronization
              <select
                value={mode}
                disabled={connected || busy}
                onChange={(e) => {
                  chooseMode(e.target.value as typeof mode)
                  split(false)
                  setRepo('')
                  setRepoToken('')
                  setPin('')
                  setUrl('')
                  setToken('')
                  setConsent(false)
                }}
              >
                <option value="s3">Own bucket · S3, R2 or compatible</option>
                <option value="github">Private GitHub · knowledge only</option>
                <option value="mesh">Direct peers · offline draft review</option>
                <option value="peer">Designated peer · LAN or VPN</option>
                <option value="node">Company node</option>
                <option value="cloud">Encrypted cloud</option>
              </select>
            </label>
            {pinned && !connected && (
              <label>
                Coordinator certificate fingerprint
                <input
                  required
                  placeholder="64 lowercase hexadecimal characters"
                  pattern="[0-9a-f]{64}"
                  value={pin}
                  onChange={(e) => {
                    setPin(e.target.value)
                    setConsent(false)
                  }}
                />
              </label>
            )}
            {mode === 'peer' && (
              <p>
                The designated computer must be online to synchronize and approve shared replies. No
                b3.inbox cloud is used.
              </p>
            )}
            <h4>{accountName(state.settings.mode, state.settings.host)}</h4>

            {mesh && (
              <p>
                Exchange drafts while other devices are online. Review conflicting edits here. Direct
                peers cannot send or resolve shared tickets. Configure the private group on each device
                first.
              </p>
            )}
            {bucket && (
              <p>
                Use a dedicated bucket with conditional writes. Setup writes a synthetic test object to
                verify concurrent updates. Saved replies and claim records are stored in your bucket.
              </p>
            )}
            {github && (
              <p>
                Only guidance you publish goes to GitHub. Repository history retains encrypted versions.
                No draft coordination.
              </p>
            )}
            {!connected && state.security?.company && !state.security.modes.includes(mode) && (
              <p role="alert">This mode is not enabled by your company.</p>
            )}
            <label>
              {bucket
                ? 'Bucket URL'
                : github
                  ? 'Private repository URL'
                  : mesh
                    ? 'Private group identifier'
                    : 'Team service URL'}
              <input
                required
                readOnly={connected || busy}
                type="url"
                list="approved-storage"
                value={url}
                placeholder={
                  github
                    ? 'https://github.com/company/guides'
                    : bucket
                      ? 'https://bucket.s3.eu-central-1.amazonaws.com'
                      : mesh
                        ? 'https://support.mesh.invalid'
                        : mode === 'cloud'
                          ? 'https://sync.b3inbox.com'
                          : 'https://192.168.1.20:7360'
                }
                onChange={(e) => {
                  setConsent(false)
                  setUrl(e.target.value)
                  if (pinned) setPin(endpoints.find((x) => x.url === e.target.value)?.pin || '')
                }}
              />
            </label>
            <datalist id="approved-storage">
              {endpoints.map((x) => (
                <option key={x.url} value={x.url} />
              ))}
            </datalist>
            {!connected && endpoints.length > 0 && (
              <div className="line">
                {endpoints.map((x) => (
                  <button
                    type="button"
                    className="link"
                    key={x.url}
                    onClick={() => {
                      setUrl(x.url)
                      setPin(x.pin || '')
                      setConsent(false)
                    }}
                  >
                    Use {x.url}
                  </button>
                ))}
              </div>
            )}
            {state.departmentNames && Object.keys(state.departmentNames).length ? (
              <label>
                Department
                <DepartmentField
                  names={state.departmentNames}
                  value={department}
                  disabled={connected || busy}
                  empty=""
                  change={(id) => {
                    setConsent(false)
                    setDept(id)
                  }}
                />
              </label>
            ) : (
              <label>
                {scope[0].toUpperCase() + scope.slice(1)} ID
                <input
                  required
                  readOnly={connected || busy || state.settings.mode === 'outlook'}
                  list="available-departments"
                  value={department}
                  onChange={(e) => {
                    setConsent(false)
                    setDept(e.target.value)
                  }}
                  placeholder="Exact ID from your ticket source"
                />
              </label>
            )}
            <datalist id="available-departments">
              {[...new Set(state.items.map((i) => i.department))].map((d) => (
                <option key={d} value={d} />
              ))}
            </datalist>
          </>
        )}
        {connected ? (
          <label className="line">
            <input
              type="checkbox"
              required
              disabled={busy}
              checked={consent}
              onChange={(e) => setConsent(e.target.checked)}
            />
            {team.sharing?.drafts === false
              ? 'Disconnect this department and forget locally enabled shared guides.'
              : github
                ? 'Disconnect the repository and forget locally enabled guidance.'
                : 'Remove pending shared drafts, their chats and enabled guidance from this account.'}{' '}
            Remote copies remain.
          </label>
        ) : (
          <>
            {github ? (
              <RepoLogin
                value={token}
                change={(v) => {
                  setConsent(false)
                  setToken(v)
                }}
              />
            ) : (
              !mesh && (
                <label>
                  {bucket ? 'AWS credentials profile name' : 'Personal team token'}
                  <input
                    type={bucket ? 'text' : 'password'}
                    autoComplete="off"
                    placeholder={bucket ? 'b3-inbox' : undefined}
                    required
                    minLength={bucket ? 1 : 32}
                    disabled={busy}
                    value={token}
                    onChange={(e) => {
                      setConsent(false)
                      setToken(e.target.value)
                    }}
                  />
                </label>
              )
            )}
            {!github && (
              <>
                <label className="line">
                  <input
                    type="checkbox"
                    checked={separate}
                    onChange={(e) => {
                      split(e.target.checked)
                      setConsent(false)
                      setRepoToken('')
                    }}
                  />
                  Store knowledge separately in private GitHub
                </label>
                {separate && (
                  <>
                    <label>
                      Private repository URL
                      <input
                        type="url"
                        required
                        placeholder="https://github.com/company/guides"
                        value={repo}
                        onChange={(e) => {
                          setRepo(e.target.value)
                          setConsent(false)
                        }}
                      />
                    </label>
                    <RepoLogin
                      value={repoToken}
                      change={(v) => {
                        setRepoToken(v)
                        setConsent(false)
                      }}
                    />
                  </>
                )}
                <p>
                  Content is encrypted on this device. Storage providers can see activity metadata. Your
                  AI provider receives drafting context.
                </p>
                <p aria-live="polite">
                  {department.trim() ? (
                    <>
                      <strong>{count} local drafts</strong> in{' '}
                      {departmentName(state.departmentNames, department.trim())}. Shared versions can
                      replace matching drafts.
                    </>
                  ) : (
                    'Choose a ' + scope + ' to check which drafts will sync.'
                  )}
                </p>
              </>
            )}
            <label className="line">
              <input
                type="checkbox"
                required
                disabled={busy}
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
              />
              {github
                ? 'Connect this repository for encrypted guidance.'
                : 'Share existing and future unsent replies in this ' + scope + '.'}
            </label>
          </>
        )}
        {connected && team.github && <p>Guidance repository · {team.github}</p>}
        {(error || team.error) && (
          <p role="alert" className="error">
            {error || team.error}
          </p>
        )}
      </div>
      <footer>
        <button type="button" disabled={busy} onClick={close}>
          {connected ? 'Cancel' : 'Keep personal'}
        </button>
        <button
          className="primary"
          disabled={
            busy ||
            !consent ||
            (!connected &&
              (state.security?.locked ||
                !state.security?.modes.includes(mode) ||
                (separate && !repoToken) ||
                (github && !token)))
          }
        >
          {busy
            ? connected
              ? 'Disconnecting…'
              : 'Connecting…'
            : connected
              ? 'Disconnect'
              : 'Start sharing'}
        </button>
      </footer>
    </form>
  )
}
