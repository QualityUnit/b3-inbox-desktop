import test from 'node:test'
import assert from 'node:assert/strict'
import { ticketLink } from '../src/core/ticketLink'
import type { InboxMode, Ticket } from '../src/types'
function link(mode: InboxMode, host: string, id = '123', extras: Partial<Ticket> = {}) {
  return ticketLink({ mode, host }, { source: mode, id, ...extras })
}
test('ticket links target the active agent account and use connector-specific identifiers', () => {
  assert.equal(
    link('liveagent', 'https://support.example.com', 'abc_123-X'),
    'https://support.example.com/agent/#Conversation;id=abc_123-X',
  )
  assert.equal(link('zendesk', 'https://work.zendesk.com'), 'https://work.zendesk.com/agent/tickets/123')
  for (const mode of ['freshdesk', 'freshservice'] as const)
    assert.equal(
      link(mode, 'https://work.' + mode + '.com'),
      'https://work.' + mode + '.com/a/tickets/123',
    )
  assert.equal(
    link('jira', 'https://work.atlassian.net', '123', { issueKey: 'TEAM-4' }),
    'https://work.atlassian.net/browse/TEAM-4',
  )
  assert.equal(
    link('intercom', 'https://team.intercom.com'),
    'https://app.intercom.com/a/inbox/team/inbox/shared/all/conversation/123',
  )
  assert.equal(
    link('helpscout', 'https://45.helpscout.com', '123', { conversationNumber: 456 }),
    'https://secure.helpscout.net/conversation/123/456',
  )
  assert.equal(
    link('gmail', 'team+1@example.com', 'ab12'),
    'https://mail.google.com/mail/u/?authuser=team%2B1%40example.com#all/ab12',
  )
  assert.equal(
    link('outlook', 'team@example.com', 'thread', { messageId: 'AQ+/=' }),
    'https://outlook.office.com/mail/deeplink/read/AQ%2B%2F%3D',
  )
})
test('browser links reject invalid identifiers, foreign accounts, injected URLs and demo tickets', () => {
  const host = 'https://desk.example'
  for (const bad of [
    'file:///tmp',
    'javascript:alert(1)',
    'http://desk.example',
    'https://me:password@desk.example',
    host + '/path',
    host + '?redirect=x',
    host + '#other',
  ])
    assert.equal(link('liveagent', bad), undefined)
  for (const id of [
    '',
    '../../',
    '..',
    'abc&x=1',
    'a;id=b',
    '//other.example',
    'https://other.example',
    '%23',
    'x#abc',
  ])
    assert.equal(link('liveagent', host, id), undefined)
  assert.equal(link('liveagent', host, '123', { source: 'zendesk' }), undefined)
  assert.equal(link('demo', host), undefined)
  assert.equal(link('zendesk', host), undefined)
  assert.equal(link('outlook', 'team@example.com', '123', { messageId: '../bad' }), undefined)
})
