import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { executablePath } from './path'
import { z } from 'zod'
import type { KnowledgeQuery, Draft, Evidence, Message, Ticket } from '../types'
import { ticketTask, context, draft, environment, instructions, outputSchema } from './shared'

// Claude Code 2.1.358. --bare disables subscription authentication. Safe mode
// suppresses user customizations. Enterprise-managed policy remains trusted.
const isolation = [
  '--safe-mode',
  '--restricted',
  '--strict-mcp-config',
  '--settings',
  JSON.stringify({ disableAllHooks: true, forceLoginMethod: 'claudeai' }),
]
const subscribed = z.object({
  loggedIn: z.literal(true),
  authMethod: z.literal('claude.ai'),
  apiProvider: z.literal('firstParty'),
  forcedLoginMethod: z.literal('claudeai'),
  subscriptionType: z.enum(['pro', 'max', 'team', 'enterprise']),
})
const count = z.number().int().nonnegative()
const resultSchema = z.object({
  type: z.literal('result'),
  subtype: z.literal('success'),
  is_error: z.literal(false),
  structured_output: draft,
  usage: z
    .object({
      input_tokens: count,
      output_tokens: count,
      cache_creation_input_tokens: count.nullish(),
      cache_read_input_tokens: count.nullish(),
    })
    .nullish()
    .catch(undefined),
})
const loginError =
  'Sign in to a Claude Code subscription using claude auth login. API keys are unsupported.'

async function call(executable: string, cwd: string, text?: string, task?: string): Promise<unknown> {
  const auth = text === undefined
  const args = auth
    ? ['auth', 'status', '--json']
    : [
        '--print',
        '--output-format',
        'json',
        '--tools',
        '',
        '--permission-mode',
        'dontAsk',
        '--permission-prompts',
        'none',
        '--disable-slash-commands',
        '--no-chrome',
        '--no-session-persistence',
        '--system-prompt-snapshot',
        'off',
        '--system-prompt',
        task ?? instructions,
        '--json-schema',
        JSON.stringify(outputSchema),
      ]
  const env = environment(executable)
  delete env.CODEX_HOME
  // Claude uses USER to locate its subscription credentials on macOS.
  if (process.env.USER) env.USER = process.env.USER
  env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC = '1'
  const unix = process.platform !== 'win32'
  const child = spawn(executable, [...isolation, ...args], {
    env,
    cwd,
    detached: unix,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'ignore'],
  })
  // Never surface process output or errors containing ticket or account details.
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let bytes = 0
    const stop = (message: string) => {
      clearTimeout(timer)
      reject(Error(message))
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        try {
          if (unix) process.kill(-child.pid, 'SIGKILL')
          else child.kill()
        } catch {
          /* Already terminated. */
        }
      }
    }
    const timer = setTimeout(() => stop('Claude Code timed out.'), auth ? 20000 : 120000)
    child.once('error', () => stop('Unable to launch Claude Code. Check the CLI path.'))
    child.stdin.once('error', () => stop('Claude Code stopped before reading the prompt.'))
    child.stdout.once('error', () => stop('Could not read the Claude Code response.'))
    child.stdout.on('data', (chunk: Buffer) => {
      bytes += chunk.length
      if (bytes > 512 * 1024) return stop('Claude Code response is too large.')
      chunks.push(chunk)
    })
    child.once('close', (code) => {
      clearTimeout(timer)
      if (code !== 0)
        return reject(
          Error(auth ? loginError : 'Claude Code failed. Check sign-in, quota and CLI version.'),
        )
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        reject(Error('Invalid Claude Code response.'))
      }
    })
    // Ticket content is only passed over stdin, never argv or a file.
    child.stdin.end(text)
  })
}

async function withSubscription<T>(path: string, fn: (executable: string, cwd: string) => Promise<T>) {
  const executable = path.trim() || 'claude'
  if (!executablePath(executable, 'claude')) {
    throw Error('Choose a trusted Claude Code executable.')
  }
  const cwd = await mkdtemp(join(tmpdir(), 'inbox-claude-'))
  try {
    if (!subscribed.safeParse(await call(executable, cwd)).success) throw Error(loginError)
    return await fn(executable, cwd)
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

export async function checkClaude(executable: string) {
  await withSubscription(executable, async () => {})
}

export async function generate(
  claudePath: string,
  ticket: Ticket,
  evidence: Evidence[],
  chat: Message[],
  previous?: Draft,
  onTokens?: (tokens: number) => void,
  searches?: KnowledgeQuery[],
): Promise<Draft> {
  const text = context(ticket, evidence, chat, previous, searches)
  return withSubscription(claudePath, async (executable, cwd) => {
    const result = resultSchema.safeParse(await call(executable, cwd, text, ticketTask(chat)))
    if (!result.success) throw Error('Claude Code returned an invalid draft. Retry or review manually.')
    const { usage, structured_output } = result.data
    if (usage) {
      const tokens =
        usage.input_tokens +
        usage.output_tokens +
        (usage.cache_creation_input_tokens ?? 0) +
        (usage.cache_read_input_tokens ?? 0)
      if (Number.isSafeInteger(tokens)) onTokens?.(tokens)
    }
    return structured_output
  })
}

export function plan(executable: string, text: string, task: string) {
  return withSubscription(
    executable,
    async (path, cwd) => resultSchema.parse(await call(path, cwd, text, task)).structured_output,
  )
}
