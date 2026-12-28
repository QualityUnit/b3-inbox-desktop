import { useId, useRef } from 'react'
import { Check, ChevronsUpDown, Inbox, Layers, Plus } from 'lucide-react'
import type { InboxMode, Snapshot } from '../types'
import { sourceNames, accountName } from './desks'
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
}: {
  state: Snapshot
  disabled: boolean
  select: (project: string, account: string) => void
  manage: (action: ProjectAction) => void
}) {
  const id = useId()
  const ref = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const project = state.projects.find((p) => p.id === state.projectId)
  const account = project?.accounts.find((a) => a.id === state.accountId)
  const close = () => ref.current?.hidePopover()
  function activate(fn: () => void) {
    close()
    fn()
  }
  return (
    <>
      <button
        className="projectTrigger"
        disabled={disabled}
        ref={trigger}
        popoverTarget={id}
        aria-haspopup="menu"
        aria-label={'Switch project or account · ' + project?.name + ' · ' + account?.label}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            ref.current?.showPopover()
          }
        }}
      >
        <DeskIcon mode={account?.mode ?? state.settings.mode} />
        <span>
          <b className="truncate">{project?.name}</b>
          <small className="truncate">{account?.label}</small>
        </span>
        <ChevronsUpDown size={15} />
      </button>
      <div
        id={id}
        ref={ref}
        popover="auto"
        role="menu"
        aria-label="Projects and accounts"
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
            e.currentTarget
              .querySelector<HTMLButtonElement>('[aria-checked=true],button:first-child')
              ?.focus()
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
          const buttons = Array.from(e.currentTarget.querySelectorAll('button'))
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
        </div>
        <div className="projectActions">
          <button role="menuitem" onClick={() => activate(() => manage('add'))}>
            <Plus />
            Add project
          </button>
          <button role="menuitem" onClick={() => activate(() => manage('manage'))}>
            <Layers />
            Manage projects
          </button>
        </div>
      </div>
    </>
  )
}
