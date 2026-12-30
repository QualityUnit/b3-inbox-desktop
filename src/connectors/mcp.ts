import { command, toolNames } from './operations'
import type { Operation, ActionName } from '../core/ticketActions'
import { checkAccess } from './access'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { z } from 'zod'

const row = z.object({
  id: z.string(),
  code: z.string(),
  subject: z.string(),
  departmentId: z.string(),
  status: z.string(),
  lastActivityAt: z.string(),
  channel: z.string().nullish(),
  contactEmail: z.string().nullish(),
  assignedAgentId: z.string().nullish(),
})
const page = z.object({
  messages: z.array(
    z.object({
      id: z.string(),
      type: z.string(),
      author: z.string(),
      text: z.string().nullish(),
      createdAt: z.string(),
      recipients: z.unknown(),
      attachments: z.array(z.object({ id: z.string().optional(), fileName: z.string() })).optional(),
    }),
  ),
  nextCursor: z.string().nullish(),
})

export class Gateway {
  constructor(private client: Client) {}

  private async read(tool: string, args: Record<string, unknown>): Promise<unknown> {
    const result = await this.client.callTool({ name: tool, arguments: args })
    if (result.isError) {
      if (/-32050|daily tool call limit/i.test(JSON.stringify(result.content)))
        throw Error('LiveAgent MCP daily tool call limit reached.')
      throw Error('LiveAgent MCP rejected ' + tool)
    }
    if (result.structuredContent) return result.structuredContent
    const first = Array.isArray(result.content) ? result.content[0] : undefined
    if (first?.type !== 'text') throw Error('Expected a JSON response from ' + tool)
    return JSON.parse(first.text)
  }

  async departments() {
    const entry = z.object({ id: z.string().min(1).max(128), name: z.string().trim().min(1).max(512) })
    return z
      .object({ departments: z.array(entry).max(10000) })
      .parse(await this.read('list_departments', {})).departments
  }

  async search(department: string, limit: number, progress?: (n: number) => void) {
    z.number().int().min(1).max(10000).parse(limit)
    const entry = z.object({
      id: z.string(),
      subject: z.string().nullish(),
      code: z.string().optional(),
      contactEmail: z.string().nullish(),
      lastActivityAt: z.string().optional(),
      departmentId: z.string().optional(),
      status: z.string().optional(),
    })
    const items = new Map<string, z.infer<typeof entry>>()
    let cursor: string | undefined
    const seen = new Set<string>()
    for (let page = 0; items.size < limit; page++) {
      if (page >= 250) throw Error('LiveAgent search exceeded 250 pages. Narrow the department.')
      const size = Math.min(50, limit - items.size)
      const response = await this.read('search_tickets', {
        status: ['new', 'open'],
        sortBy: 'changed',
        limit: size,
        ...(cursor ? { cursor } : {}),
        ...(department ? { departmentId: department } : {}),
      })
      const parsed = z
        .object({ tickets: z.array(entry).max(size), nextCursor: z.string().max(4096).nullish() })
        .parse(response)
      for (const t of parsed.tickets) if (!items.has(t.id)) items.set(t.id, t)
      progress?.(items.size)
      if (!parsed.nextCursor || items.size >= limit) break
      if (seen.has(parsed.nextCursor)) throw Error('Repeated LiveAgent search cursor. Sync again.')
      cursor = parsed.nextCursor
      seen.add(cursor)
    }
    return [...items.values()]
  }

  async metadata(ticketId: string) {
    const result = row.parse(await this.read('get_ticket_metadata', { ticketId }))
    if (result.id !== ticketId) throw Error('LiveAgent MCP returned another ticket.')
    return result
  }

  async history(ticketId: string) {
    const seen = new Set<string>()
    const messages: z.infer<typeof page>['messages'] = []
    let cursor: string | null | undefined
    do {
      const current = page.parse(
        await this.read('get_ticket_messages', {
          ticketId,
          order: 'asc',
          ...(cursor ? { since: cursor } : {}),
        }),
      )
      messages.push(...current.messages)
      cursor = current.nextCursor
      if (cursor && (seen.has(cursor) || seen.size >= 99))
        throw Error('LiveAgent couldn’t load the whole conversation. Retry or open the ticket in LiveAgent.')
      if (cursor) seen.add(cursor)
    } while (cursor)
    return messages
  }

  private async tools() {
    const tools = []
    let cursor: string | undefined
    for (let i = 0; i < 20; i++) {
      const page = await this.client.listTools(cursor ? { cursor } : undefined)
      tools.push(...page.tools)
      if (!page.nextCursor) return tools
      cursor = page.nextCursor
    }
    throw Error('Incomplete LiveAgent capabilities.')
  }
  async supported(names: ActionName[]) {
    const tools = await this.tools()
    return names.filter((k) =>
      tools.some(
        (t) =>
          t.name === toolNames[k] &&
          t.inputSchema.properties?.ticketId &&
          (k !== 'resolve' ||
            (t.inputSchema.properties.silent as { type?: string })?.type === 'boolean'),
      ),
    )
  }
  async agents() {
    return z
      .object({ agents: z.array(z.object({ id: z.string(), name: z.string() })).max(10000) })
      .parse(await this.read('list_agents', {})).agents
  }
  async manage(id: string, op: Operation) {
    const params = command(id, op)
    const tool = (await this.tools()).find((t) => t.name === params.name)
    if (
      !tool ||
      Object.keys(params.arguments).some((k) => !Object.hasOwn(tool.inputSchema.properties ?? {}, k))
    )
      throw Error('Missing LiveAgent capability.')
    const result = await this.client.callTool(params)
    if (result.isError) throw Error('LiveAgent rejected the action. Verify before retrying.')
  }
  async checkAction(action: 'send' | 'resolve') {
    const tools = await this.tools()
    const name = action === 'send' ? 'reply_via_email' : 'resolve_ticket'
    const fields = tools.find((t) => t.name === name)?.inputSchema.properties
    const required =
      action === 'send'
        ? { text: z.object({ type: z.literal('string') }) }
        : { silent: z.object({ type: z.literal('boolean') }) }
    if (
      !z.object({ ticketId: z.unknown().refine((x) => x != null), ...required }).safeParse(fields)
        .success
    )
      throw Error('LiveAgent MCP lacks the required ' + name + ' capability.')
  }

  async execute(ticketId: string, action: 'send' | 'resolve', body: string) {
    const result = await this.client.callTool(
      action === 'send'
        ? { name: 'reply_via_email', arguments: { ticketId, text: body } }
        : { name: 'resolve_ticket', arguments: { ticketId, silent: true } },
    )
    if (result.isError)
      throw Error('LiveAgent MCP rejected the action. Verify the ticket before retrying.')
  }
}

export async function withMcp<T>(
  base: string,
  run: (gateway: Gateway) => Promise<T>,
  account?: { endpoint: string; token: string },
): Promise<T> {
  const endpoint = account?.endpoint ?? process.env.LIVEAGENT_MCP_URL
  const token = account?.token ?? process.env.LIVEAGENT_MCP_TOKEN
  if (!endpoint || !token)
    throw Error('Set LIVEAGENT_MCP_URL and LIVEAGENT_MCP_TOKEN for LiveAgent MCP.')
  const url = new URL(endpoint)
  if (url.origin !== base || url.protocol !== 'https:' || url.username || url.password)
    throw Error('LiveAgent MCP must use the same HTTPS origin as the REST API.')
  const client = new Client({ name: 'b3.inbox', version: '0.1.0' })
  let denied = 0
  const transport = new StreamableHTTPClientTransport(url, {
    requestInit: {
      headers: { Authorization: 'Bearer ' + token },
      redirect: 'error',
    },
    fetch: async (input, init) => {
      const response = await fetch(input, {
        ...init,
        redirect: 'error',
        signal: AbortSignal.timeout(30000),
      })
      if (response.status === 401 || response.status === 403) denied = response.status
      return response
    },
  })
  try {
    await client.connect(transport)
    return await run(new Gateway(client))
  } catch (e) {
    checkAccess(denied)
    throw e
  } finally {
    await client.close().catch(() => {})
  }
}
