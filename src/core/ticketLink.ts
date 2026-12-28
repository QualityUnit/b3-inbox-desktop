import type { Settings, Ticket } from '../types'

// Only construct known helpdesk routes. Never accept a destination from the renderer or message body.
export function ticketLink(
  { mode, host }: Pick<Settings, 'mode' | 'host'>,
  ticket: Pick<Ticket, 'source' | 'id' | 'issueKey' | 'messageId' | 'conversationNumber'>,
): string | undefined {
  const { id, source } = ticket
  if (source !== mode || mode === 'demo' || typeof id !== 'string' || !id || id.length > 512) return
  if (mode === 'outlook') {
    const message = ticket.messageId
    if (message && /^[a-zA-Z0-9+_/=-]{1,512}$/.test(message))
      return 'https://outlook.office.com/mail/deeplink/read/' + encodeURIComponent(message)
    return
  }
  if (!/^[A-Za-z0-9_-]+$/.test(id)) return
  if (mode === 'gmail') {
    if (/^[^\s@]+@[^\s@]+$/.test(host))
      return 'https://mail.google.com/mail/u/?authuser=' + encodeURIComponent(host) + '#all/' + id
    return
  }
  let url: URL
  try {
    url = new URL(host)
  } catch {
    return
  }
  if (url.protocol !== 'https:' || host !== url.origin || url.username || url.password) return
  if (mode === 'liveagent') return host + '/agent/#Conversation;id=' + id
  if (!/^[1-9]\d*$/.test(id)) return
  switch (mode) {
    case 'zendesk':
    case 'freshdesk':
    case 'freshservice':
      if (url.hostname.endsWith('.' + mode + '.com'))
        return host + (mode === 'zendesk' ? '/agent/tickets/' : '/a/tickets/') + id
      return
    case 'jira':
      if (url.hostname.endsWith('.atlassian.net')) {
        const key = ticket.issueKey
        return host + '/browse/' + (key && /^[a-zA-Z][a-zA-Z0-9_]*-\d+$/.test(key) ? key : id)
      }
      return
    case 'intercom': {
      const workspace = /^([a-z0-9_-]+)\.intercom\.com$/.exec(url.hostname)?.[1]
      if (workspace)
        return 'https://app.intercom.com/a/inbox/' + workspace + '/inbox/shared/all/conversation/' + id
      return
    }
    case 'helpscout': {
      const n = ticket.conversationNumber
      if (/^\d+\.helpscout\.com$/.test(url.hostname))
        return (
          'https://secure.helpscout.net/conversation/' +
          id +
          (n && Number.isSafeInteger(n) && n > 0 ? '/' + n : '')
        )
    }
  }
}
