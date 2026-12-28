import type { InboxMode, Item } from '../types'

export const actionLabels = {
  resolve: 'Resolve without reply',
  answered: 'Mark as answered',
  postpone: 'Postpone',
  spam: 'Mark as spam',
  note: 'Add internal note',
  assign: 'Assign to agent',
  unassign: 'Unassign',
  transfer: 'Transfer to department',
  addTags: 'Add tags',
  removeTags: 'Remove tags',
  summary: 'Update ticket summary',
  field: 'Set field value',
  clearField: 'Remove field value',
  reopen: 'Reopen',
  notSpam: 'Mark as not spam',
  delete: 'Delete permanently',
  restore: 'Restore as closed',
  pending: 'Mark as pending',
  hold: 'Put on hold',
  close: 'Close',
  junk: 'Move to Junk',
  read: 'Mark as read',
  unread: 'Mark as unread',
  star: 'Star',
  unstar: 'Remove star',
}
export type ActionName = keyof typeof actionLabels
export type Operation = {
  kind: ActionName
  value?: string
  until?: string
  code?: string
  format?: string
}
export type Options = { actions: ActionName[]; agents?: { id: string; name: string }[]; stamp?: string }
export function labelFor(mode: InboxMode, k: ActionName) {
  return k === 'resolve' && ['gmail', 'outlook'].includes(mode) ? 'Archive' : actionLabels[k]
}
export const terminal: ActionName[] = [
  'resolve',
  'answered',
  'postpone',
  'spam',
  'junk',
  'pending',
  'hold',
  'close',
  'delete',
  'restore',
]
const common: Record<InboxMode, ActionName[]> = {
  demo: ['resolve', 'answered', 'postpone', 'spam'],
  liveagent: [],
  gmail: ['resolve', 'spam', 'read', 'unread', 'star', 'unstar'],
  outlook: ['resolve', 'junk'],
  freshdesk: ['resolve', 'pending', 'close', 'note'],
  freshservice: ['resolve', 'pending', 'close', 'note'],
  zendesk: ['resolve', 'pending', 'hold', 'note'],
  intercom: ['resolve', 'postpone'],
  jira: ['resolve', 'note'],
  helpscout: ['resolve', 'pending'],
}
export function available(t: Item): ActionName[] {
  if (t.summaryOnly || !['queued', 'failed', 'review', 'ready', 'resolved'].includes(t.status)) return []
  if (t.status === 'resolved') {
    if (t.source !== 'liveagent') return []
    switch (t.outcome?.kind ?? 'resolve') {
      case 'resolve':
        return ['reopen']
      case 'spam':
        return ['notSpam']
      case 'delete':
        return ['restore']
      default:
        return []
    }
  }
  return t.source === 'liveagent'
    ? [
        'postpone',
        'resolve',
        'answered',
        'spam',
        'note',
        'assign',
        'unassign',
        'transfer',
        'addTags',
        'removeTags',
        'summary',
        'field',
        'clearField',
        'delete',
      ]
    : common[t.source]
}
export function checkOperation(op: Operation) {
  const v = op.value?.trim() || ''
  if (!Object.hasOwn(actionLabels, op.kind)) throw Error('Unknown ticket action.')
  if (
    ['assign', 'transfer', 'note', 'addTags', 'removeTags', 'summary', 'field', 'clearField'].includes(
      op.kind,
    ) &&
    !v
  )
    throw Error('Enter a value.')
  if (v.length > 10000 || v.includes('\0')) throw Error('Check the value length.')
  if (['assign', 'transfer', 'clearField'].includes(op.kind) && !/^[-a-zA-Z0-9_]{1,128}$/.test(v))
    throw Error('Invalid identifier.')
  if (op.kind === 'postpone') {
    const time = Date.parse(op.until || '')
    const max = new Date()
    max.setUTCFullYear(max.getUTCFullYear() + 5)
    if (!Number.isFinite(time) || time <= Date.now() || time > max.getTime())
      throw Error('Choose a future time within five years.')
  }
  if (
    ['addTags', 'removeTags'].includes(op.kind) &&
    !v.split(',').every((t) => t.trim() && t.trim().length <= 128)
  )
    throw Error('Enter comma-separated tags.')
  if (
    op.kind === 'field' &&
    (!op.code?.trim() ||
      !['stringValue', 'singleValue', 'booleanValue', 'multiValue', 'postalAddress'].includes(
        op.format ?? '',
      ))
  )
    throw Error('Choose a field type and enter its code.')
  if (op.kind === 'field' && op.format === 'booleanValue' && !['true', 'false'].includes(v))
    throw Error('Use true or false.')
  if (op.kind === 'field' && op.format === 'postalAddress') {
    const obj = JSON.parse(v)
    if (!obj || typeof obj !== 'object' || Array.isArray(obj))
      throw Error('Enter a JSON address object.')
  }
}
