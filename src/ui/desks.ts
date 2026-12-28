import type { InboxMode } from '../types'

export const sourceNames = {
  demo: 'Demo',
  liveagent: 'LiveAgent',
  gmail: 'Gmail',
  outlook: 'Outlook',
  zendesk: 'Zendesk',
  freshdesk: 'Freshdesk',
  freshservice: 'Freshservice',
  intercom: 'Intercom',
  helpscout: 'Help Scout',
  jira: 'Jira Service Management Cloud',
} satisfies Record<InboxMode, string>
export type Source = InboxMode
export const isMail = (mode: Source) => mode === 'gmail' || mode === 'outlook'
export const isDesk = (mode: Source) => mode !== 'demo' && mode !== 'liveagent' && !isMail(mode)
export const scopeName = (mode: Source) => {
  switch (mode) {
    case 'intercom':
      return 'team'
    case 'helpscout':
      return 'mailbox'
    case 'jira':
      return 'service desk'
    case 'outlook':
      return 'folder'
    case 'gmail':
      return 'label'
    default:
      return isDesk(mode) ? 'group' : 'department'
  }
}
export const scopeTitle = (mode: Source) => {
  const name = scopeName(mode)
  return name[0].toUpperCase() + name.slice(1)
}
export const scopePlural = (mode: Source) => (mode === 'helpscout' ? 'mailboxes' : scopeName(mode) + 's')
export const scopeLabel = (mode: Source) =>
  scopeTitle(mode) + ' ID' + (mode === 'jira' ? ' (required)' : ' (optional)')
export const scopePlaceholder = (mode: Source) =>
  mode === 'jira' ? 'Numeric service desk ID' : 'All ' + scopePlural(mode)
export const scopeError = (mode: Source) =>
  'Enter a positive ' + scopeName(mode) + ' ID without leading zeros.'
export const hostLabel = (mode: Source) =>
  mode === 'intercom'
    ? 'Workspace ID'
    : mode === 'helpscout'
      ? 'Mailbox ID'
      : isMail(mode)
        ? sourceNames[mode] + ' account'
        : 'Helpdesk URL'
const tenantDomain = (mode: Source) => (mode === 'jira' ? 'atlassian.net' : mode + '.com')
export const hostExample = (mode: Source) =>
  mode === 'intercom'
    ? 'abc12345'
    : mode === 'helpscout'
      ? '123456'
      : isDesk(mode)
        ? 'https://your-team.' + tenantDomain(mode)
        : 'https://support.example.com'
export const hostError = (mode: Source) =>
  mode === 'intercom'
    ? 'Enter your Intercom workspace ID without a URL.'
    : mode === 'helpscout'
      ? 'Enter a numeric Help Scout mailbox ID.'
      : 'Use ' + hostExample(mode) + ' without a path.'

export function validGroupId(value: string) {
  const id = value.trim()
  return !id || (/^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id)))
}
export function validScope(mode: Source, value: string) {
  if (mode === 'helpscout' || isMail(mode)) return !value.trim()
  if (mode === 'jira' && !value.trim()) return false
  return !isDesk(mode) || validGroupId(value)
}

export function tenantOrigin(mode: Source, input: string) {
  if (mode === 'intercom') {
    const id = /^https:\/\/([a-z0-9][a-z0-9_-]{0,62})\.intercom\.com\/?$/i.exec(input.trim())
    return id ? 'https://' + id[1].toLowerCase() + '.intercom.com' : ''
  }
  const match = /^https:\/\/([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.([a-z]+\.[a-z]+)\/?$/i.exec(
    input.trim(),
  )
  if (!match || !isDesk(mode) || match[2].toLowerCase() !== tenantDomain(mode)) return ''
  if (mode === 'helpscout' && !validGroupId(match[1])) return ''
  return new URL(input.trim()).origin
}
export function wizardHost(mode: Source, input: string) {
  const value = input.trim()
  return tenantOrigin(
    mode,
    mode === 'intercom' || mode === 'helpscout' ? 'https://' + value + '.' + tenantDomain(mode) : value,
  )
}
export const displayHost = (mode: Source, host: string) =>
  mode === 'intercom' || mode === 'helpscout' ? host.split('.')[0].replace(/^https:\/\//, '') : host

export function deskKey(mode: Source, value: string, identifier: string) {
  const token = value.trim()
  if (mode === 'helpscout') {
    const clientId = identifier.trim()
    return clientId && token ? JSON.stringify({ clientId, clientSecret: token }) : ''
  }
  if (mode !== 'zendesk' && mode !== 'jira') return token
  const email = identifier.trim()
  return token && /^[^\s@:]+@[^\s@:]+\.[^\s@:]+$/.test(email) ? JSON.stringify({ email, token }) : ''
}
export const credentialError = (mode: Source) =>
  mode === 'helpscout'
    ? 'Enter both the OAuth client ID and client secret.'
    : mode === 'zendesk' || mode === 'jira'
      ? 'Enter both the account email and API token.'
      : mode === 'intercom'
        ? 'Enter your private app access token.'
        : 'Enter a ' + sourceNames[mode] + ' API key.'

export function accountName(mode: Source, host: string) {
  return mode === 'intercom' || mode === 'helpscout'
    ? sourceNames[mode] + ' · ' + hostLabel(mode) + ' ' + displayHost(mode, host)
    : host
}
