import { DeviceApproval } from './DeviceApproval'
import { useState } from 'react'
import { Cloud, LockKeyhole, Plus, ShieldCheck } from 'lucide-react'
import type { OrganizationAction, OrganizationView, Snapshot } from '../types'
import { departmentName } from '../core/departments'
import { DeskIcon } from './ProjectPicker'
import { Protection } from './Protection'
import { scopeTitle } from './desks'

export function OrganizationAccess({
  state,
  org,
  run,
  configure,
  switchAccount,
  security,
  wizard,
  close,
  refresh,
}: {
  state: Snapshot
  org: OrganizationView['organizations'][number]
  run: (action: OrganizationAction) => Promise<void>
  configure?: () => void
  switchAccount?: (project: string, account: string) => Promise<void>
  security?: () => void
  wizard?: boolean
  close: () => void
  refresh: () => Promise<void>
}) {
  const [picked, pick] = useState('')
  const [adding, add] = useState('')
  const [draftConsent, shareDrafts] = useState('')
  const [guideConsent, shareGuides] = useState('')
  const { accountId, security: policy, settings, team } = state
  const local = state.projects
    .filter((project) => state.workspaceId === org.id && project.workspaceId === org.id)
    .flatMap((project) =>
      project.accounts.filter((a) => a.mode !== 'demo').map((account) => ({ project, account })),
    )
  const current = local.find((row) => row.account.id === accountId)
  const grant = current && org.grants.find((g) => g.host === current.account.host)
  const departments =
    grant?.departments.filter((d) => !settings.department || d === settings.department) ?? []
  const department = departments.includes(picked)
    ? picked
    : departments.length === 1
      ? departments[0]
      : ''
  const label = (d: string) => departmentName(state.departmentNames, d)
  const available = [
    ...new Set([
      ...Object.keys(state.departmentNames ?? {}),
      settings.department,
      ...state.items.map((i) => i.department),
    ]),
  ]
    .filter(
      (d) => d && (!settings.department || d === settings.department) && !grant?.departments.includes(d),
    )
    .sort((a, b) => label(a).localeCompare(label(b)))
  const count = state.items.filter(
    (i) =>
      i.department === department &&
      i.draft?.body.trim() &&
      ['queued', 'ready', 'review', 'failed'].includes(i.status),
  ).length
  const approved =
    policy?.hostedScopes?.includes(JSON.stringify([settings.mode, settings.host, department])) ||
    (policy?.company === org.id &&
      !policy.locked &&
      policy.modes.includes('cloud') &&
      policy.approvedScopes?.includes(JSON.stringify([settings.mode, settings.host, department])) !==
        false &&
      (!policy.endpoints?.length ||
        policy.endpoints.some((e) => e.mode === 'cloud' && e.url === 'https://sync.b3inbox.com')))
  const scope = JSON.stringify([org.id, grant?.id, accountId, department, policy?.epoch, count])
  const sharing = { drafts: draftConsent === scope, knowledge: guideConsent === scope }
  const enabled = sharing.drafts || sharing.knowledge
  const connect = () => {
    if (!grant || !department || !approved || state.workspaceId !== org.id) return
    shareDrafts('')
    shareGuides('')
    void run({ type: 'connect', accountId, grantId: grant.id, department, sharing })
  }
  const matching = org.grants.flatMap((g) => local.filter((row) => row.account.host === g.host))
  return (
    <>
      <section>
        <h3>Helpdesk access</h3>
        {org.grants.map((g) => {
          const matches = local.filter((row) => row.account.host === g.host)
          return (
            <div key={g.id} className="orgGrant">
              <strong>{g.host}</strong>
              <p>
                {g.role} · {g.departments.map((d) => (grant?.id === g.id ? label(d) : d)).join(', ')}
              </p>
              {matches.map(({ account, project }) => (
                <div key={account.id} className="orgItem">
                  <DeskIcon mode={account.mode} />
                  <div>
                    <strong>{project.name}</strong>
                    <p>{account.label}</p>
                  </div>
                  {accountId === account.id ? (
                    <span>Current</span>
                  ) : (
                    switchAccount && (
                      <button onClick={() => switchAccount(project.id, account.id)}>Open project</button>
                    )
                  )}
                </div>
              ))}
              {!matches.length && <p>Add this helpdesk to a project in {org.name}.</p>}
            </div>
          )
        })}
        {!org.grants.length && (
          <p>
            {org.role === 'Owner'
              ? 'Add a helpdesk to choose what to share.'
              : 'No helpdesks assigned. Ask the owner for access.'}
          </p>
        )}
        {wizard ? (
          <button onClick={close}>Continue project setup</button>
        ) : (
          configure &&
          (!matching.length ||
            org.grants.some((g) => !local.some((row) => row.account.host === g.host))) && (
            <button onClick={configure}>
              <Plus />
              Set up project
            </button>
          )
        )}
        {!wizard && current && org.role === 'Owner' && (
          <details>
            <summary>
              {grant ? 'Add another ' + scopeTitle(settings.mode).toLowerCase() : 'Add current helpdesk'}
            </summary>
            <p>
              Register {current.account.host} with {org.name}. No tickets or drafts are uploaded.
            </p>
            {available.length ? (
              <>
                <label>
                  {scopeTitle(settings.mode)}
                  <select value={adding} onChange={(e) => add(e.target.value)}>
                    <option value="">Choose one</option>
                    {available.map((d) => (
                      <option key={d} value={d}>
                        {label(d)}
                      </option>
                    ))}
                  </select>
                </label>
                <button
                  disabled={!available.includes(adding)}
                  onClick={async () => {
                    await run({ type: 'assign', accountId, department: adding })
                    add('')
                  }}
                >
                  Add access
                </button>
              </>
            ) : (
              <p>
                {grant
                  ? 'All known departments have access.'
                  : 'Sync tickets to load available departments.'}
              </p>
            )}
          </details>
        )}
      </section>
      {!wizard && grant && (
        <section>
          <h3>
            <LockKeyhole />
            Encrypted sync
          </h3>
          {team.url ? (
            <div className="orgItem">
              <Cloud />
              <div>
                <strong>{team.error || 'Connected'}</strong>
                <p>
                  {label(team.department)} ·{' '}
                  {team.sharing
                    ? [
                        team.sharing.drafts && 'Unsent drafts',
                        team.sharing.knowledge && 'Reviewed guides',
                      ]
                        .filter(Boolean)
                        .join(' · ') || 'Chat only'
                    : team.url}
                </p>
              </div>
              {security && <button onClick={security}>Manage sync</button>}
            </div>
          ) : (
            <>
              {!departments.length && <p>Switch to an account with an assigned department.</p>}
              <label>
                {scopeTitle(settings.mode)}
                <select
                  value={department}
                  onChange={(e) => {
                    pick(e.target.value)
                    shareDrafts('')
                    shareGuides('')
                  }}
                >
                  <option value="">Choose one</option>
                  {departments.map((d) => (
                    <option key={d} value={d}>
                      {label(d)}
                    </option>
                  ))}
                </select>
              </label>
              {department &&
                (!approved ? (
                  <div className="orgGrant">
                    {policy?.company && policy.company !== org.id ? (
                      <p>
                        This device has different access settings. Use a profile approved for {org.name}.
                      </p>
                    ) : policy && !policy.pinned && !policy.managed && state.workspaceId === org.id ? (
                      <DeviceApproval
                        key={department}
                        account={accountId}
                        department={department}
                        owner={org.role === 'Owner'}
                        refresh={refresh}
                      />
                    ) : (
                      <>
                        <p>
                          Ask your administrator to approve this device for <b>{org.name}</b> and enable
                          encrypted cloud sync.
                        </p>
                        <Protection state={state} refresh={refresh} dept={department} enrollmentOnly />
                      </>
                    )}
                  </div>
                ) : (
                  <>
                    <p className="orgNote">
                      <ShieldCheck />
                      Device approved · {org.name}
                    </p>
                    <label className="orgConsent">
                      <input
                        type="checkbox"
                        checked={sharing.drafts}
                        onChange={(e) => shareDrafts(e.target.checked ? scope : '')}
                      />
                      <span>
                        <strong>Unsent drafts · {label(department)}</strong>
                        <br />
                        Share {count} current drafts and future drafts. Matching shared drafts can
                        replace local versions.
                      </span>
                    </label>
                    <label className="orgConsent">
                      <input
                        type="checkbox"
                        checked={sharing.knowledge}
                        onChange={(e) => shareGuides(e.target.checked ? scope : '')}
                      />
                      <span>
                        <strong>Reviewed knowledge</strong>
                        <br />
                        Open or submit guides according to your role. Private guides stay on this
                        computer.
                      </span>
                    </label>
                    {policy?.required && !sharing.drafts && (
                      <p>Your organization requires shared drafts before sending replies.</p>
                    )}
                    <button className="primary" disabled={!enabled} onClick={connect}>
                      <LockKeyhole />
                      Start encrypted sync
                    </button>
                    {!enabled && policy?.pinned && policy.chatAllowed !== false && (
                      <button onClick={connect}>Connect for chat only</button>
                    )}
                  </>
                ))}
            </>
          )}
        </section>
      )}
    </>
  )
}
