import { DeviceApproval } from './DeviceApproval'
import { useState } from 'react'
import {
  Building2,
  ChevronRight,
  FolderInput,
  Laptop,
  LockKeyhole,
  Settings2,
  ShieldCheck,
} from 'lucide-react'
import type { Snapshot } from '../types'
import { useOrganization } from './Organization'
import { Mobile } from './Mobile'
import { TeamSettings } from './Team'
import { departmentName } from '../core/departments'
import google from './assets/google-signin.svg'
import './sharingHome.css'
import { Protection } from './Protection'
import { scopeTitle } from './desks'
import { BookOpen, FilePenLine, Check, Search } from 'lucide-react'

export function SharingHome({
  state,
  refresh,
  close,
  guard,
  preferred,
}: {
  state: Snapshot
  refresh: () => Promise<void>
  close: () => void
  preferred?: string
  guard: () => boolean
}) {
  const org = useOrganization()
  const [advanced, configure] = useState(false)
  const workspace = org.organizations.find((o) => o.id === state.workspaceId)
  const project = state.projects.find((p) => p.id === state.projectId)
  const account = project?.accounts.find((a) => a.id === state.accountId)
  const connected = !!state.team.url
  const personal = !state.workspaceId
  const needsAccess =
    workspace?.role === 'Owner' &&
    account &&
    !connected &&
    !workspace.grants.some((g) => g.host === account.host)
  const canMove = personal && org.canMove && !connected
  const shared = state.team.sharing
  const consent = shared
    ? [shared.drafts && 'Drafts', shared.knowledge && 'Reviewed knowledge']
        .filter(Boolean)
        .join(' · ') || 'Chat only'
    : state.team.mode === 'github'
      ? 'Reviewed knowledge'
      : 'Drafts'
  const locked = state.security?.locked
  const status = locked
    ? 'Device approval needed'
    : state.team.error
      ? 'Sharing interrupted'
      : connected
        ? consent
        : 'Sharing off'
  const open = () => {
    if (!guard()) return
    close()
    org.open({ guard })
  }
  if (advanced)
    return <TeamSettings state={state} refresh={refresh} close={close} back={() => configure(false)} />
  if (workspace && org.selected?.id === workspace.id && account && state.settings.mode !== 'demo')
    return (
      <ProjectSharing
        state={state}
        preferred={preferred}
        refresh={refresh}
        advanced={() => configure(true)}
        guard={guard}
      />
    )
  return (
    <div className="scroll sharingHome">
      <div className="shareIdentity">
        {personal ? <Laptop /> : <Building2 />}
        <div>
          <small>{personal ? 'Personal workspace' : 'Organization'}</small>
          <strong>
            {personal
              ? project?.name || 'Personal'
              : workspace?.name || org.selected?.name || 'Organization'}
          </strong>
          <span>{[!personal && project?.name, account?.label].filter(Boolean).join(' · ')}</span>
        </div>
      </div>
      <div className="shareSummary">
        <div>
          <LockKeyhole />
          <div>
            <strong>Encrypted on this computer</strong>
            <span>Private guides stay on this device.</span>
          </div>
        </div>
        <div>
          <ShieldCheck />
          <div>
            <strong>{status}</strong>
            <span>
              {locked
                ? 'Ask your administrator to renew access.'
                : needsAccess
                  ? 'Add this helpdesk to choose what to share. Tickets stay local.'
                  : connected
                    ? departmentName(state.departmentNames, state.team.department)
                    : 'Your team can’t see your local drafts or guides.'}
            </span>
          </div>
        </div>
      </div>
      {connected && (
        <div role="status" className="shareSync">
          <strong>Draft sync</strong>
          <small>
            {state.team.error
              ? 'Could not sync. Check the connection.'
              : state.team.sharing?.drafts === false || state.team.mode === 'github'
                ? 'Off'
                : state.team.checking
                  ? 'Checking for updates…'
                  : state.team.checkedAt
                    ? 'Last checked ' + new Date(state.team.checkedAt).toLocaleTimeString()
                    : 'Waiting for a shared draft'}
          </small>
          {state.team.sharing?.knowledge !== false && (
            <small>Open a shared guide to follow changes.</small>
          )}
        </div>
      )}
      {canMove && (
        <button
          className="shareChoice preferred"
          data-move-projects
          disabled={org.busy}
          onClick={() => {
            close()
            org.move({ guard })
          }}
        >
          <FolderInput />
          <span>
            Move personal projects to {org.selected?.name}
            <small>Keep tickets and knowledge on this computer. Choose what to share later.</small>
          </span>
          <ChevronRight />
        </button>
      )}
      <button className="shareChoice" disabled={org.busy} onClick={open}>
        {org.signedIn ? <Building2 /> : <img src={google} alt="" />}
        <span>
          {org.signedIn
            ? personal
              ? 'Manage organizations'
              : 'Manage team sharing'
            : 'Sign in with Google'}
          <small>
            {org.signedIn
              ? personal
                ? org.selected?.name || org.email
                : needsAccess
                  ? 'Choose Add current helpdesk to get started.'
                  : 'Choose a department and what to share.'
              : 'Join your team or create an organization.'}
          </small>
        </span>
        <ChevronRight />
      </button>
      <Mobile state={state} />
      {state.settings.mode !== 'demo' && (
        <button className="shareChoice secondary" data-advanced-sharing onClick={() => configure(true)}>
          <Settings2 />
          <span>
            {connected ? 'Connection settings' : 'Advanced setup'}
            <small>
              {connected
                ? 'Manage or disconnect this connection.'
                : 'Administrator files and private servers'}
            </small>
          </span>
          <ChevronRight />
        </button>
      )}
    </div>
  )
}

function ProjectSharing({
  state,
  preferred,
  refresh,
  advanced,
  guard,
}: {
  state: Snapshot
  preferred?: string
  refresh: () => Promise<void>
  advanced: () => void
  guard: () => boolean
}) {
  const org = useOrganization()
  const workspace = org.selected!
  const { team, settings, security, accountId } = state
  const owner = workspace.role === 'Owner'
  const grants = workspace.grants.filter((g) => g.host === settings.host)
  const granted = grants.flatMap((g) => g.departments)
  const name = (d: string) => departmentName(state.departmentNames, d)
  const options = [
    ...new Set([
      ...granted,
      ...(owner
        ? [
            settings.department,
            ...Object.keys(state.departmentNames ?? {}),
            ...state.items.map((i) => i.department),
          ]
        : []),
    ]),
  ]
    .filter((d) => d && (!settings.department || settings.department === d))
    .sort((a, b) => name(a).localeCompare(name(b)))
  const [picked, pick] = useState(preferred || '')
  const [query, search] = useState('')
  const [saved, savedFor] = useState('')
  const [error, warn] = useState('')
  const [choice, choose] = useState({ key: '', drafts: false, knowledge: false })
  const department = team.url
    ? team.department
    : options.includes(picked)
      ? picked
      : options.length === 1
        ? options[0]
        : ''
  const grant = grants.find((g) => g.departments.includes(department))
  const count = state.items.filter(
    (i) =>
      i.department === department &&
      i.draft?.body.trim() &&
      ['queued', 'ready', 'review', 'failed'].includes(i.status),
  ).length
  const key = JSON.stringify([workspace.id, accountId, grant?.id, department, security?.epoch, count])
  const scope = JSON.stringify([settings.mode, settings.host, department])
  const approved =
    security?.hostedScopes?.includes(scope) ||
    (!!security &&
      !security.locked &&
      security.company === workspace.id &&
      security.modes.includes('cloud') &&
      !!security.approvedScopes?.includes(scope) &&
      (!security.endpoints?.length ||
        security.endpoints.some((e) => e.mode === 'cloud' && e.url === 'https://sync.b3inbox.com')))
  const sharing = choice.key === key ? choice : { key, drafts: false, knowledge: false }
  const submit = async () => {
    if (!department || org.busy || !guard()) return
    warn('')
    try {
      if (!grant && owner) await org.projectAction({ type: 'assign', department, accountId })
      else if (grant && approved && (sharing.drafts || sharing.knowledge))
        await org.projectAction({
          type: 'connect',
          department,
          accountId,
          grantId: grant.id,
          sharing: { drafts: sharing.drafts, knowledge: sharing.knowledge },
        })
    } catch (e) {
      warn(
        e instanceof Error
          ? e.message.replace(/^Error invoking remote method .*?: Error: /, '')
          : 'Could not update sharing. Try again.',
      )
    }
  }
  const visible = options.filter((d) => name(d).toLowerCase().includes(query.trim().toLowerCase()))
  return (
    <div className="scroll sharingHome projectSharing">
      <div className="shareIdentity">
        <Building2 />
        <div>
          <strong>{workspace.name}</strong>
          <span>{settings.host.replace(/^https?:\/\//, '')}</span>
        </div>
      </div>
      {department && (
        <div className="line">
          <strong>{name(department)}</strong>
          {!team.url && options.length > 1 && (
            <button
              className="link right"
              disabled={org.busy}
              onClick={() => {
                pick('')
                search('')
                warn('')
                choose({ key: '', drafts: false, knowledge: false })
              }}
            >
              Change
            </button>
          )}
        </div>
      )}
      {team.url ? (
        <>
          <div className="shareSync" role="status">
            <strong>
              {team.error
                ? 'Sharing interrupted'
                : team.checking
                  ? 'Syncing…'
                  : team.checkedAt
                    ? 'Last checked ' + new Date(team.checkedAt).toLocaleTimeString()
                    : 'Connected'}
            </strong>
            <span>
              {team.sharing
                ? [team.sharing.drafts && 'Unsent drafts', team.sharing.knowledge && 'Reviewed guides']
                    .filter(Boolean)
                    .join(' · ') || 'Chat only'
                : team.mode === 'github'
                  ? 'Reviewed guides'
                  : 'Project sync'}
            </span>
            {team.error && <small>Check your connection and organization access.</small>}
          </div>
          <button onClick={advanced}>Manage connection</button>
        </>
      ) : !options.length ? (
        <p role="status">
          {owner
            ? 'Sync the inbox first to load available departments.'
            : 'Ask your organization owner for access to this helpdesk.'}
        </p>
      ) : !department ? (
        <>
          <strong>Choose a {scopeTitle(settings.mode).toLowerCase()}</strong>
          {options.length > 7 && (
            <label className="projectFind">
              <Search size={16} />
              <input
                aria-label="Find department"
                placeholder="Search…"
                value={query}
                onChange={(e) => search(e.target.value)}
              />
            </label>
          )}
          <div className="projectChoices">
            {visible.map((d) => (
              <button key={d} onClick={() => pick(d)}>
                {name(d)}
                <ChevronRight size={16} />
              </button>
            ))}
            {!visible.length && <p>No matches</p>}
          </div>
        </>
      ) : !grant ? (
        <>
          <p>
            Give your account access to {name(department)} in {workspace.name}. Nothing is uploaded yet.
          </p>
          <button className="primary" disabled={org.busy} onClick={submit}>
            {org.busy ? 'Adding…' : 'Add ' + name(department)}
          </button>
        </>
      ) : !approved && security && !security.pinned && !security.managed ? (
        <DeviceApproval
          key={scope}
          account={accountId}
          department={department}
          owner={owner}
          refresh={refresh}
        />
      ) : !approved ? (
        <>
          <div className="shareSync">
            <strong>Device approval required</strong>
            <span>
              {security?.locked
                ? 'Your approval expired or was revoked.'
                : 'This computer needs approval to share with ' + name(department) + '.'}
            </span>
          </div>
          {!security?.managed && (
            <>
              <button
                className="primary"
                onClick={async () => {
                  try {
                    if (await window.inbox.exportDevice()) savedFor(department)
                  } catch {
                    warn('Choose a writable folder and try again.')
                  }
                }}
              >
                Save device request
              </button>
              <small role="status">
                {saved === department
                  ? 'Saved. Send the file to your administrator for ' + name(department) + '.'
                  : 'Send the request to your administrator, then import their approval below.'}
              </small>
            </>
          )}
          {security?.managed ? (
            <p>Contact your organization administrator.</p>
          ) : (
            <Protection
              key={department}
              state={state}
              refresh={refresh}
              dept={department}
              enrollmentOnly
            />
          )}
        </>
      ) : (
        <>
          <strong>What should your team share?</strong>
          {(['drafts', 'knowledge'] as const).map((type) => (
            <button
              key={type}
              className="shareChoice"
              aria-pressed={sharing[type]}
              disabled={org.busy}
              onClick={() => choose({ ...sharing, [type]: !sharing[type] })}
            >
              {type === 'drafts' ? <FilePenLine /> : <BookOpen />}
              <span>
                {type === 'drafts' ? 'Unsent drafts' : 'Reviewed knowledge'}
                <small>
                  {type === 'drafts'
                    ? count + ' now and future drafts. Team edits can replace local drafts.'
                    : 'Share guides you submit for review.'}
                </small>
              </span>
              {sharing[type] && <Check />}
            </button>
          ))}
          <button
            className="primary"
            onClick={submit}
            disabled={org.busy || (!sharing.drafts && !sharing.knowledge)}
          >
            {org.busy ? 'Connecting…' : 'Start sharing'}
          </button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="sharePrivacy">
        <LockKeyhole size={15} />
        Ticket history and private guides stay on this computer.
      </div>
    </div>
  )
}
