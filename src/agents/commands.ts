import { attachment, fileRule } from './attachment'
import { planWithProvider } from '../agents/provider'
import { z } from 'zod'
import type { Settings } from '../types'
const actions = [
  'inbox',
  'ready',
  'needs input',
  'in progress',
  'completed',
  'search',
  'department',
  'account',
  'next',
  'previous',
  'similar',
  'select all',
  'clear',
  'usage',
  'knowledge',
  'editor',
  'trends',
  'backtest',
  'range',
  'target',
  'skills',
  'tasks',
  'sync',
  'index',
  'draft',
  'schedule',
  'pause',
  'revise',
  'retry',
  'help',
] as const
const command = z.enum(actions)
export type Command = { action: (typeof actions)[number]; value: string }
export const prompt = `Interpret one human request for the inbox UI. Return only a single proposed action. No tools, no execution, never claim success. group must be one of: ${actions.join(', ')}. body must be "-" unless knowledge (optional guide search terms, up to 256 characters), search, department, account or revise (literal search, exact department, exact account label or revision instruction), schedule (only "sync N", "draft N" or "index N", N integer interval minutes 5 to 43200), pause (sync, draft or index), range (YYYY-MM-DD YYYY-MM-DD inclusive, UTC today is ${new Date().toISOString().slice(0, 10)}), or target (number of prepared drafts 0 to 100, zero for on demand). Prepare or revise drafts for human review only. Use help for any request to approve, send, close, archive or resolve. For unsupported, ambiguous, multiple or security-related requests use help. Set reason to a short summary and needsInput false.`
export function parseCommand(group: string, body: string): Command {
  const action = command.parse(group)
  const value = body === '-' ? '' : body.trim()
  if (action === 'knowledge') {
    if (value.length > 256) throw Error('Use up to 256 characters for guide search.')
  } else if (action === 'range') {
    const [from, to] = z.tuple([z.iso.date(), z.iso.date()]).parse(value.split(' '))
    if (from > to || to > new Date().toISOString().slice(0, 10))
      throw Error('Choose a valid past date range.')
  } else if (action === 'target') {
    if (!/^(0|[1-9][0-9]?|100)$/.test(value)) throw Error('Choose a target between 0 and 100.')
  } else if (action === 'schedule') {
    const m = /^(sync|draft|index) ([1-9]\d{0,4})$/.exec(value)
    if (!m || Number(m[2]) < 5 || Number(m[2]) > 43200)
      throw Error('Use an interval of 5 to 43200 minutes.')
  } else if (action === 'pause') {
    if (!/^(sync|draft|index)$/.test(value)) throw Error('Unknown task.')
  } else if (['search', 'department', 'account', 'revise'].includes(action)) {
    if (!value || value.length > 2000) throw Error('Missing or long command argument.')
  } else if (value) throw Error('Unexpected argument.')
  return { action, value }
}
export async function plan(s: Settings, input: string, raw?: unknown) {
  const file = attachment.parse(raw)
  const text = z.string().trim().min(1).max(2000).parse(input)
  const simple = /^(knowledge|search|department|account|schedule|pause|revise|range|target) (.+)$/i.exec(
    text,
  )
  if (!file && simple) {
    try {
      return parseCommand(simple[1].toLowerCase(), simple[2])
    } catch {
      if (s.provider === 'demo') return parseCommand('help', '-')
    }
  }
  if (!file && command.safeParse(text.toLowerCase()).success)
    return parseCommand(text.toLowerCase(), '-')
  if (s.provider === 'demo') return parseCommand('help', '-')
  const result = await planWithProvider(
    s,
    file ? JSON.stringify({ request: text, file }) : text,
    file ? prompt + ' ' + fileRule : prompt,
  )
  return result.needsInput ? parseCommand('help', '-') : parseCommand(result.group, result.body)
}
