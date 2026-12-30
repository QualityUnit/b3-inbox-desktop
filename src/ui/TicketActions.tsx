import React, { useEffect, useState } from 'react'
import {
  Ellipsis,
  MonitorUp,
  MailCheck,
  Undo2,
  Mail,
  MailOpen,
  Star,
  StarOff,
  Pause,
  FilePenLine,
  FileMinus,
  RotateCcw,
  UserRoundMinus,
  Tags,
  Archive,
  ShieldCheck,
  Clock,
  CheckCheck,
  ShieldAlert,
  MessageSquare,
  ArrowRightLeft,
  UserRound,
  Tag,
  Trash2,
  ChevronLeft,
  ChevronRight,
  Check,
} from 'lucide-react'
import {
  checkOperation,
  labelFor,
  available,
  type ActionName,
  type Operation,
  type Options,
} from '../core/ticketActions'
import type { Item, Snapshot } from '../types'
import './ticketActions.css'
import { ranked } from './actionUsage'
const icons = {
  postpone: Clock,
  resolve: CheckCheck,
  spam: ShieldAlert,
  junk: ShieldAlert,
  note: MessageSquare,
  transfer: ArrowRightLeft,
  assign: UserRound,
  unassign: UserRoundMinus,
  answered: MailCheck,
  reopen: Undo2,
  read: MailOpen,
  unread: Mail,
  star: Star,
  unstar: StarOff,
  pending: Clock,
  hold: Pause,
  close: Archive,
  field: FilePenLine,
  clearField: FileMinus,
  summary: FilePenLine,
  restore: RotateCcw,
  notSpam: ShieldCheck,
  addTags: Tag,
  removeTags: Tags,
  delete: Trash2,
}
const prompts: Partial<Record<ActionName, string>> = {
  note: 'Internal note',
  summary: 'Ticket summary',
  addTags: 'Tags separated by commas',
  removeTags: 'Tags separated by commas',
  clearField: 'Field value ID',
  field: 'Value',
  assign: 'Agent ID',
  transfer: 'Department ID',
}
function local(d: Date) {
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}
export function SupportInvitation() {
  const [failed, setFailed] = useState(false)
  return (
    <>
      <button
        data-support-portal
        type="button"
        onClick={(e) => {
          if (!e.isTrusted) return
          setFailed(false)
          void window.inbox.supportPortal().catch(() => setFailed(true))
        }}
      >
        <MonitorUp aria-hidden="true" size={18} /> Invite to remote support
      </button>
      {failed && (
        <p role="alert">Could not open remote support. Check your agent access and connection.</p>
      )}
    </>
  )
}
export function ActionBar({
  ticket,
  usage,
  disabled,
  open,
}: {
  ticket: Item
  usage?: Snapshot['actionUsage']
  disabled: boolean
  open: (initial?: ActionName) => void
}) {
  const ref = React.useRef<HTMLDivElement>(null)
  const [slots, resize] = useState(1)
  React.useLayoutEffect(() => {
    const bar = ref.current!
    const measure = () => resize(Math.max(1, Math.floor((bar.clientWidth + 2) / 34)))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(bar)
    return () => observer.disconnect()
  }, [])
  const actions = ranked(usage, available(ticket))
  const visible = actions.slice(0, Math.min(3, slots - 1))
  return (
    <div ref={ref} className="actionBar" role="group" aria-label="Ticket actions">
      {visible.map((k) => {
        const Icon = k === 'resolve' && ['gmail', 'outlook'].includes(ticket.source) ? Archive : icons[k]
        const label = labelFor(ticket.source, k)
        return (
          <button
            key={k}
            className="icon"
            disabled={disabled}
            title={label}
            aria-label={label}
            onClick={() => open(k)}
          >
            <Icon />
          </button>
        )
      })}
      <button
        className="icon"
        title="More actions"
        aria-label="More actions"
        aria-haspopup="dialog"
        disabled={disabled}
        onClick={() => open()}
      >
        <Ellipsis />
      </button>
    </div>
  )
}
export function TicketActions({
  ticket: t,
  initial,
  state,
  submit,
}: {
  ticket: Item
  initial?: ActionName
  state: Snapshot
  submit: (op: Operation, stamp?: string) => void
}) {
  const [options, set] = useState<Options>()
  const [error, warn] = useState('')
  const [kind, pick] = useState<ActionName>()
  const [value, edit] = useState('')
  const [until, time] = useState('')
  const [code, field] = useState('')
  const [format, type] = useState('stringValue')
  const [filter, search] = useState('')
  const account = state.accountId
  useEffect(() => {
    let active = true
    window.inbox
      .ticketActions(account, t.id, t.version)
      .then((o) => {
        if (!active) return
        set(o)
        if (initial && o.actions.includes(initial)) pick(initial)
        else if (initial) warn('This action is unavailable. Choose another action.')
      })
      .catch((e) => {
        if (active) warn(e.message)
      })
    return () => {
      active = false
    }
  }, [account, t.id, t.version, initial])
  const label = (k: ActionName) => labelFor(t.source, k)
  const directory =
    kind === 'transfer'
      ? Object.entries(state.departmentNames ?? {}).map(([id, name]) => ({ id, name }))
      : kind === 'assign'
        ? options?.agents
        : undefined
  const choices = directory?.filter((a) =>
    (a.name + ' ' + a.id).toLowerCase().includes(filter.toLowerCase()),
  )
  function select(k: ActionName) {
    warn('')
    edit('')
    search('')
    if (
      ![
        'postpone',
        'delete',
        'field',
        'clearField',
        'note',
        'assign',
        'transfer',
        'summary',
        'addTags',
        'removeTags',
      ].includes(k)
    )
      return submit({ kind: k }, options?.stamp)
    pick(k)
  }
  return (
    <div className="ticketOps">
      <small>
        {t.id} · {t.subject}
      </small>
      {error && <p role="alert">{error}</p>}
      {!kind && <SupportInvitation />}
      {!options && !error && <p>Checking available actions…</p>}
      {options && !options.actions.length && <p>No actions available for this ticket.</p>}
      {options && !kind && (
        <div className="opsGrid">
          {ranked(state.actionUsage, options.actions).map((k) => {
            const Icon = icons[k as keyof typeof icons] ?? Check
            return (
              <button key={k} className={k === 'delete' ? 'danger' : ''} onClick={() => select(k)}>
                <Icon size={16} />
                {label(k)}
                <ChevronRight className="right" size={14} />
              </button>
            )
          })}
        </div>
      )}
      {kind && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            try {
              const op: Operation = {
                kind,
                ...(value.trim() ? { value: value.trim() } : {}),
                ...(kind === 'postpone' ? { until: new Date(until).toISOString() } : {}),
                ...(kind === 'field' ? { format, code } : {}),
              }
              checkOperation(op)
              submit(op, options?.stamp)
            } catch (e) {
              warn((e as Error).message)
            }
          }}
        >
          <button
            type="button"
            className="link"
            onClick={() => {
              pick(undefined)
              warn('')
            }}
          >
            <ChevronLeft />
            All actions
          </button>
          <h3>{label(kind)}</h3>
          {kind === 'postpone' && (
            <>
              <div className="line">
                {[
                  ['In 1 hour', 1],
                  ['Tomorrow', 24],
                  ['In a week', 168],
                ].map(([text, h]) => (
                  <button
                    type="button"
                    key={text}
                    onClick={() => {
                      const d = new Date()
                      d.setHours(d.getHours() + Number(h))
                      time(local(d))
                    }}
                  >
                    {text}
                  </button>
                ))}
              </div>
              <label>
                Reopen at · {Intl.DateTimeFormat().resolvedOptions().timeZone}
                <input
                  type="datetime-local"
                  required
                  min={local(new Date())}
                  value={until}
                  onChange={(e) => time(e.target.value)}
                />
              </label>
              {t.source === 'liveagent' && (
                <label>
                  Internal note (optional)
                  <textarea value={value} onChange={(e) => edit(e.target.value)} />
                </label>
              )}
            </>
          )}
          {kind === 'delete' && (
            <p>Deleting permanently closes this ticket. Even after restoration, you cannot reopen it.</p>
          )}
          {kind === 'field' && (
            <>
              <label>
                Field definition code
                <input required value={code} onChange={(e) => field(e.target.value)} />
              </label>
              <div className="line">
                {Object.entries({
                  stringValue: 'Text',
                  singleValue: 'Choice',
                  multiValue: 'List',
                  booleanValue: 'Boolean',
                  postalAddress: 'Address JSON',
                }).map(([key, title]) => (
                  <button
                    key={key}
                    type="button"
                    className={format === key ? 'primary' : ''}
                    onClick={() => type(key)}
                  >
                    {title}
                  </button>
                ))}
              </div>
            </>
          )}
          {directory?.length ? (
            <>
              <input
                aria-label="Filter choices"
                placeholder="Search by name or ID"
                value={filter}
                onChange={(e) => search(e.target.value)}
              />
              <div className="opsChoices">
                {choices?.map((a) => (
                  <button
                    key={a.id}
                    aria-pressed={a.id === value}
                    type="button"
                    onClick={() => edit(a.id)}
                  >
                    {a.name}
                    <small>{a.id}</small>
                    {value === a.id && <Check />}
                  </button>
                ))}
              </div>
            </>
          ) : (
            prompts[kind] && (
              <label>
                {prompts[kind]}
                <textarea
                  required
                  rows={kind === 'note' || kind === 'summary' ? 5 : 2}
                  maxLength={10000}
                  value={value}
                  onChange={(e) => edit(e.target.value)}
                />
              </label>
            )
          )}
          <button
            type="submit"
            className={kind === 'delete' ? 'danger' : 'primary'}
            disabled={!!directory?.length && !choices?.some((a) => a.id === value)}
          >
            {label(kind)}
          </button>
        </form>
      )}
    </div>
  )
}
