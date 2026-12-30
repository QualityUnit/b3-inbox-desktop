import { useId, useRef } from 'react'
import {
  Building2,
  Check,
  ChevronRight,
  ChevronsUpDown,
  FolderInput,
  Inbox,
  Laptop,
  Layers,
  Plus,
  Settings2,
} from 'lucide-react'
import type { InboxMode, Snapshot } from '../types'
import { sourceNames, accountName } from './desks'
import { useOrganization } from './Organization'
import google from './assets/google-signin.svg'
import './projectPicker.css'

const assets = import.meta.glob<string>('./assets/inboxes/*', {
  eager: true,
  query: '?url',
  import: 'default',
})
export function DeskIcon({ mode }: { mode: InboxMode }) {
  if (mode === 'demo') return <Inbox className="deskIcon" aria-label="Demo" />
  const file =
    mode === 'jira'
      ? 'jira-service-management.svg'
      : mode === 'helpscout'
        ? 'help-scout.png'
        : mode + '.png'
  return <img className="deskIcon" src={assets['./assets/inboxes/' + file]} alt={sourceNames[mode]} />
}
export type ProjectAction = 'add' | 'manage'
export function ProjectPicker({
  state,
  disabled,
  select,
  manage,
  guard,
  security,
  switchAccount,
}: {
  state: Snapshot
  disabled: boolean
  select: (project: string, account: string) => void
  guard?: () => boolean
  security?: () => void
  switchAccount?: (project: string, account: string) => Promise<void>
  manage: (action: ProjectAction) => void
}) {
  const org = useOrganization()
  const scope = state.workspaceId
  const active = org.organizations.find((o) => o.id === scope)
  const workspace = scope ? (active?.name ?? scope) : 'Personal'
  const personal = !scope
  const signedIn = org.signedIn ? (org.selected?.name ?? org.email) : undefined
  const id = useId()
  const ref = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const project = state.projects.find((p) => p.id === state.projectId)
  const account = project?.accounts.find((a) => a.id === state.accountId)
  const caption = [
    workspace,
    project?.name,
    account?.label,
    personal && signedIn ? 'Signed in to ' + signedIn : '',
  ]
    .filter(Boolean)
    .join(' · ')
  const entry = { configure: () => manage('add'), security, switchAccount, guard }
  const close = () => ref.current?.hidePopover()
  function activate(fn: () => void) {
    close()
    fn()
  }
  return (
    <>
      <button
        className="projectTrigger"
        disabled={disabled || org.busy}
        title={caption}
        ref={trigger}
        popoverTarget={id}
        aria-haspopup="menu"
        aria-label={'Switch workspace, project or account · ' + caption}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            ref.current?.showPopover()
          }
        }}
      >
        <span>
          <span className="workspaceLabel">
            {personal ? <Laptop /> : <Building2 />}
            <span className="truncate">{workspace}</span>
            {org.invitations > 0 && <span className="count">{org.invitations}</span>}
          </span>
          {account && (
            <span className="projectIdentity">
              <DeskIcon mode={account.mode} />
              <span>
                <b className="truncate">{project?.name}</b>
                <small className="truncate">{account.label}</small>
              </span>
            </span>
          )}
          {personal && signedIn && <small className="truncate">Signed in · {signedIn}</small>}
        </span>
        <ChevronsUpDown size={15} />
      </button>
      <div
        id={id}
        ref={ref}
        popover="auto"
        role="menu"
        aria-label="Workspaces, projects and accounts"
        className="projectMenu"
        onBeforeToggle={(e) => {
          if (e.newState !== 'open' || !trigger.current) return
          const r = trigger.current.getBoundingClientRect()
          const style = e.currentTarget.style
          style.left = Math.max(8, Math.min(r.left, innerWidth - 338)) + 'px'
          style.top = r.bottom + 5 + 'px'
          style.maxHeight = 'min(510px, calc(100dvh - ' + (r.bottom + 16) + 'px))'
        }}
        onToggle={(e) => {
          if (e.newState === 'open')
            (
              e.currentTarget.querySelector<HTMLButtonElement>('[aria-checked=true]') ??
              e.currentTarget.querySelector<HTMLButtonElement>('button:not(:disabled)')
            )?.focus()
        }}
        onBlur={(e) => {
          if (
            e.relatedTarget &&
            !e.currentTarget.contains(e.relatedTarget) &&
            e.relatedTarget !== trigger.current
          )
            close()
        }}
        onKeyDown={(e) => {
          e.stopPropagation()
          const buttons = Array.from(
            e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
          )
          const current = buttons.indexOf(document.activeElement as HTMLButtonElement)
          const i = (
            { ArrowDown: current + 1, ArrowUp: current - 1, Home: 0, End: buttons.length - 1 } as Record<
              string,
              number
            >
          )[e.key]
          if (typeof i === 'number') {
            e.preventDefault()
            buttons[(i + buttons.length) % buttons.length]?.focus()
          }
          if (e.key === 'Escape') {
            e.preventDefault()
            close()
            trigger.current?.focus()
          }
        }}
      >
        <div className="projectList">
          <div className="workspaceHeading">
            {personal ? <Laptop /> : <Building2 />}
            <strong className="truncate" title={workspace}>
              {workspace}
            </strong>
            <small>{personal ? 'Personal workspace' : active?.role}</small>
          </div>
          {state.projects.map((p) => (
            <div key={p.id} role="group" aria-label={p.name}>
              <div className="projectTitle truncate" title={p.name}>
                {p.name}
              </div>
              {p.accounts.map((a) => {
                const current = p.id === state.projectId && a.id === state.accountId
                const sub =
                  accountName(a.mode, a.host)?.replace(/^https?:\/\//, '') || sourceNames[a.mode]
                return (
                  <button
                    key={a.id}
                    role="menuitemradio"
                    aria-checked={current}
                    title={a.label + ' · ' + sub}
                    onClick={() =>
                      activate(() => {
                        if (!current) select(p.id, a.id)
                      })
                    }
                  >
                    <DeskIcon mode={a.mode} />
                    <span>
                      <b className="truncate">{a.label}</b>
                      <small className="truncate">{sub}</small>
                    </span>
                    {current && <Check size={16} />}
                  </button>
                )
              })}
            </div>
          ))}
          {!state.projects.length && <p className="projectTitle">No projects yet</p>}
          {org.organizations.length > 0 && (
            <div role="group" aria-label="Switch workspace" className="workspaceList">
              <div className="projectTitle">Switch workspace</div>
              {[{ id: '', name: 'Personal', role: 'On this device' }, ...org.organizations]
                .filter((o) => o.id !== (scope ?? ''))
                .map((o) => (
                  <button
                    key={o.id}
                    role="menuitem"
                    data-workspace={o.id || 'personal'}
                    onClick={() =>
                      activate(() => {
                        if (!guard || guard()) void org.switchTo(o.id || null)
                      })
                    }
                  >
                    {o.id ? <Building2 /> : <Laptop />}
                    <span>
                      <b className="truncate" title={o.name}>
                        {o.name}
                      </b>
                      <small className="truncate">
                        {o.id &&
                        org.organizations.some((other) => other.id !== o.id && other.name === o.name)
                          ? o.id
                          : o.role}
                      </small>
                    </span>
                    <ChevronRight size={14} />
                  </button>
                ))}
            </div>
          )}
          <div className="workspaceList">
            {org.canMove && (
              <button role="menuitem" data-move-projects onClick={() => activate(() => org.move(entry))}>
                <FolderInput />
                Move personal projects…
              </button>
            )}
            <button
              role="menuitem"
              data-organization
              onClick={() =>
                activate(() => {
                  if (!guard || guard()) org.open(entry)
                })
              }
            >
              {org.signedIn ? <Settings2 /> : <img alt="" src={google} />}
              <span>
                <b>{org.signedIn ? 'Manage organizations' : 'Sign in with Google'}</b>
                {org.email && (
                  <small className="truncate" title={org.email}>
                    {org.email}
                  </small>
                )}
              </span>
              {!!org.invitations && <span className="count">{org.invitations}</span>}
            </button>
          </div>
        </div>
        <div className="projectActions">
          <button role="menuitem" onClick={() => activate(() => manage('add'))}>
            <Plus />
            Add project
          </button>
          {!!state.projects.length && (
            <button role="menuitem" onClick={() => activate(() => manage('manage'))}>
              <Layers />
              Manage projects
            </button>
          )}
        </div>
      </div>
    </>
  )
}
