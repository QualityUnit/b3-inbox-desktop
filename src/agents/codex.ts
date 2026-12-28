import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { executablePath } from './path'
import { createInterface } from 'node:readline'
import { z } from 'zod'
import type { KnowledgeQuery, Draft, Evidence, Message, Ticket } from '../types'

import { ticketTask, draft, outputSchema, instructions, context, environment } from './shared'

// Match the local validator so a structurally valid but empty reply is not requested.
const codexSchema = {
  ...outputSchema,
  properties: {
    ...outputSchema.properties,
    body: { type: 'string', minLength: 1, maxLength: 24000 },
    reason: { type: 'string', minLength: 1, maxLength: 4000 },
    group: { type: 'string', minLength: 1, maxLength: 100 },
  },
}
function validateResponse(response: unknown): Draft {
  if (typeof response !== 'string' || !response.trim())
    throw Error('Codex completed without a final response. Retry or review manually.')
  let parsed: unknown
  try {
    parsed = JSON.parse(response)
  } catch {
    throw Error('Codex returned malformed JSON. Retry or review manually.')
  }
  const checked = draft.safeParse(parsed)
  if (checked.success) return checked.data
  // Only surface known field names. Neither model content nor arbitrary keys belong in the error.
  const fields = {
    body: 'reply text',
    reason: 'review explanation',
    group: 'topic',
    needsInput: 'review flag',
  }
  const issue = checked.error.issues[0]
  const key = issue.path[0]
  const name =
    typeof key === 'string' && Object.hasOwn(fields, key)
      ? fields[key as keyof typeof fields]
      : 'response'
  const problem =
    issue.code === 'too_big' ? 'too long' : issue.code === 'too_small' ? 'empty' : 'missing or invalid'
  throw Error(
    'Codex returned an invalid draft. The ' + name + ' was ' + problem + '. Retry or review manually.',
  )
}

export async function generate(
  codexPath: string,
  ticket: Ticket,
  evidence: Evidence[],
  chat: Message[],
  previous?: Draft,
  onTokens?: (tokens: number) => void,
  searches?: KnowledgeQuery[],
): Promise<Draft> {
  const text = context(ticket, evidence, chat, previous, searches)
  const executable = codexPath.trim() || 'codex'
  trustedCli(executable)
  const cwd = await mkdtemp(join(tmpdir(), 'b3-inbox-'))
  try {
    return await run(
      executable,
      cwd,
      text,
      onTokens,
      chat.at(-1)?.discussion ? ticketTask(chat) : undefined,
    )
  } finally {
    await rm(cwd, { force: true, recursive: true })
  }
}

function trustedCli(executable: string) {
  if (!executablePath(executable, 'codex')) throw Error('Choose a trusted Codex executable.')
}

const windowSchema = z.object({
  usedPercent: z.number().min(0).max(100),
  windowDurationMins: z.number().int().positive().nullable(),
  resetsAt: z
    .number()
    .int()
    .nonnegative()
    .max(8640000000000)
    .transform((seconds) => seconds * 1000)
    .nullable(),
})
const limitsSchema = z.object({
  primary: windowSchema.nullable(),
  secondary: windowSchema.nullable(),
  planType: z
    .enum([
      'free',
      'go',
      'plus',
      'pro',
      'prolite',
      'promax',
      'team',
      'self_serve_business_prolite',
      'self_serve_business_usage_based',
      'business',
      'ent26',
      'hc_consumption',
      'law',
      'finserv',
      'enterprise_cbp_automation',
      'enterprise_cbp_usage_based',
      'enterprise',
      'edu',
      'edu_plus',
      'edu_pro',
      'sci',
      'sci_plus',
      'unknown',
    ])
    .catch('unknown'),
})
function usageSummary(snapshot: unknown) {
  const limits = limitsSchema.safeParse(snapshot)
  if (!limits.success) throw Error('Invalid Codex usage response.')
  const { primary, secondary, planType } = limits.data
  const windows = [primary, secondary].flatMap((window, index) => {
    if (!window) return []
    const { usedPercent, resetsAt, windowDurationMins: minutes } = window
    let label = index ? 'Secondary' : 'Primary'
    if (minutes === 10080) label = 'Weekly'
    else if (minutes === 1440) label = 'Daily'
    else if (minutes && minutes % 60 === 0)
      label = String(minutes / 60) + (minutes === 60 ? ' hour' : ' hours')
    else if (minutes) label = String(minutes) + ' min'
    return [{ label, usedPercent, resetsAt, minutes }]
  })
  return { plan: planType as string, windows }
}

// A quota read must not open a thread or forward identity or billing details.
// Convert CLI Unix seconds to JavaScript milliseconds.
export async function readUsage(executable: string) {
  executable = executable.trim() || 'codex'
  trustedCli(executable)
  const cwd = await mkdtemp(join(tmpdir(), 'inbox-usage-'))
  try {
    return await run(executable, cwd, undefined)
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}

export async function checkCodex(executable: string) {
  trustedCli(executable)
  const cwd = await mkdtemp(join(tmpdir(), 'inbox-check-'))
  try {
    await run(executable, cwd, null)
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
}
// Never reuse a thread across tickets. The host must attest isolation before receiving any data.
type Usage = ReturnType<typeof usageSummary>
function run(executable: string, cwd: string, text: undefined): Promise<Usage>
function run(
  executable: string,
  cwd: string,
  text: string | null,
  onTokens?: (tokens: number) => void,
  task?: string,
): Promise<Draft>
async function run(
  executable: string,
  cwd: string,
  text: string | null | undefined,
  onTokens?: (tokens: number) => void,
  task?: string,
): Promise<Draft | Usage> {
  const unix = process.platform !== 'win32'
  const child = spawn(
    executable,
    ['app-server', '--stdio', '--forced-login-method', 'chatgpt', '--disable', 'hooks'],
    {
      env: environment(executable),
      cwd,
      detached: unix,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
    },
  )
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
  const stop = () => {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
    try {
      if (unix) process.kill(-child.pid, 'SIGKILL')
      else child.kill()
    } catch {
      /* Already terminated. */
    }
  }
  let failure = 'Codex stopped before returning a result. Check your CLI and sign-in.'
  const seconds = text === undefined ? 20 : 120
  const timer = setTimeout(() => {
    failure = 'Codex timed out after ' + seconds + ' seconds.'
    lines.close()
    stop()
  }, seconds * 1000)
  child.once('error', () => {
    failure = 'Unable to launch Codex. Check the CLI path.'
    lines.close()
  })
  child.stdin.on('error', () => lines.close())
  const send = (method: string, params: object, id?: number) =>
    child.stdin.write(JSON.stringify({ method, params, id }) + '\n')

  try {
    let next = 1
    let threadId: string | undefined
    let turnId: string | undefined
    let response: string | undefined
    let tokens: number | undefined
    send(
      'initialize',
      { clientInfo: { name: 'agent_inbox', version: '0.1.0' }, capabilities: { experimentalApi: true } },
      next,
    )
    for await (const line of lines) {
      // Do not surface raw server output, which may contain private customer details.
      let msg
      try {
        msg = JSON.parse(line)
      } catch {
        throw Error('Invalid Codex protocol response.')
      }
      if (!msg || typeof msg !== 'object') throw Error('Invalid Codex protocol response.')
      const { id, method, result, params } = msg
      if (id !== undefined) {
        if (method || id !== next) throw Error('Unexpected Codex request. No permissions granted.')
        if (msg.error || !result)
          throw Error(
            next === 3
              ? 'Could not start an isolated thread. Check Codex compatibility (0.180.0).'
              : 'Codex rejected the request. Check sign-in, quota and CLI version.',
          )
        if (id === 1) {
          send('initialized', {})
          if (text === undefined)
            send('account/rateLimits/read', { excludeResetCreditDetails: true }, ++next)
          else send('account/read', { refreshToken: false }, ++next)
        } else if (id === 2) {
          if (text === undefined)
            return usageSummary(result.rateLimitsByLimitId?.codex ?? result.rateLimits)
          if (result.account?.type !== 'chatgpt') throw Error('Sign in to ChatGPT using codex login.')
          send(
            'thread/start',
            {
              ephemeral: true,
              isolatedDynamicTools: true,
              dynamicTools: [],
              environments: [],
              selectedCapabilityRoots: [],
              runtimeWorkspaceRoots: [],
              cwd,
              modelProvider: 'openai',
              sandbox: 'read-only',
              approvalPolicy: 'never',
              baseInstructions: task
                ? 'Respond only to the assigned inbox task. No tools.'
                : 'You draft responses only. You have no tools or external permissions.',
              developerInstructions: task ?? instructions,
            },
            ++next,
          )
        } else if (id === 3) {
          if (
            !result.thread?.id ||
            !result.thread.ephemeral ||
            result.isolatedDynamicTools !== true ||
            result.modelProvider !== 'openai' ||
            result.sandbox?.type !== 'readOnly' ||
            result.sandbox.networkAccess !== false ||
            result.approvalPolicy !== 'never'
          ) {
            throw Error('Codex did not confirm isolation. No ticket data was sent.')
          }
          if (text === null) return { body: '', reason: '', group: '', needsInput: true }
          threadId = result.thread.id
          send(
            'turn/start',
            { threadId, input: [{ type: 'text', text }], outputSchema: codexSchema },
            ++next,
          )
        } else if (id === 4) {
          if (!result.turn?.id) throw Error('Codex did not start a turn.')
          turnId = result.turn.id
          ++next
        }
      } else if (turnId && params?.threadId === threadId) {
        if (method === 'thread/tokenUsage/updated' && params.turnId === turnId) {
          // The isolated thread has a single turn. Each update replaces the cumulative count.
          const count = params.tokenUsage?.total?.totalTokens
          if (Number.isSafeInteger(count) && count >= 0) tokens = count
        }
        if (
          method === 'item/completed' &&
          params.turnId === turnId &&
          params.item?.type === 'agentMessage' &&
          params.item.phase !== 'commentary'
        ) {
          response = params.item.text
        }
        if (method === 'turn/completed' && params.turn?.id === turnId) {
          if (params.turn.status !== 'completed')
            throw Error('Codex turn failed. Check sign-in and quota.')
          const validated = validateResponse(response)
          if (tokens !== undefined) onTokens?.(tokens)
          return validated
        }
      }
    }
    throw Error(failure)
  } finally {
    clearTimeout(timer)
    lines.close()
    stop()
  }
}

export async function plan(executable: string, text: string, task: string) {
  trustedCli(executable)
  const cwd = await mkdtemp(join(tmpdir(), 'b3-control-'))
  try {
    return await run(executable, cwd, text, undefined, task)
  } finally {
    await rm(cwd, { force: true, recursive: true })
  }
}
