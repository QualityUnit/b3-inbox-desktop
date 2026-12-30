import test from 'node:test'
import assert from 'node:assert/strict'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { LiveAgent } from '../src/connectors/live'
import { Gateway } from '../src/connectors/mcp'

// Do not inherit a developer's real MCP configuration in this test process.
delete process.env.LIVEAGENT_MCP_READ
delete process.env.LIVEAGENT_MCP_URL
delete process.env.LIVEAGENT_MCP_TOKEN

const row = {
  id: 'abc12345',
  code: 'ABC-ABCDE-123',
  subject: 'Pricing',
  owner_email: 'user@example.test',
  departmentid: 'support',
  status: 'N',
  date_changed: '2026-01-01 10:00:00',
}
const group = {
  id: 'g1',
  type: '3',
  messages: [
    {
      id: 'm1',
      type: 'M',
      datecreated: row.date_changed,
      message: '<p>How much?</p>',
      format: 'H',
    },
  ],
}

test('invalid hosts, ticket paths and empty replies fail before making any request', async () => {
  for (const host of ['http://example.test', 'https://foo@example.test', 'foo.example.test/wrong']) {
    assert.throws(() => new LiveAgent(host, 'key'))
  }
  const api = new LiveAgent('example.test', 'key')
  await assert.rejects(api.get('../settings'))
  await assert.rejects(api.act({ source: 'liveagent' } as never, 'send', '  '), /empty/)
})

test('REST listing scopes department and status, preserves notes and invalidates revisions', async (t) => {
  const api = new LiveAgent('example.test', 'key')
  const rows = [
    group,
    {
      ...group,
      id: 'g2',
      type: 'U',
      messages: [{ ...group.messages[0], id: 'm2', type: 'N', message: 'Private note' }],
    },
  ]
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    assert.equal(url.origin, 'https://example.test')
    assert.equal(init.redirect, 'error')
    assert.equal(new Headers(init.headers).get('apikey'), 'key')
    if (url.pathname === '/api/v3/tickets') {
      const filters = JSON.parse(url.searchParams.get('_filters')!)
      assert.deepEqual(filters[1], ['departmentid', 'E', 'support'])
      return Response.json(filters[0][2] === 'N' ? [row] : [])
    }
    if (url.pathname === '/api/v3/tickets/' + row.id) return Response.json(row)
    assert.equal(url.pathname, '/api/v3/tickets/' + row.id + '/messages')
    return Response.json(rows)
  })
  const [summary] = await api.list('support')
  assert.equal(summary.summaryOnly, true)
  assert.equal(fetchMock.mock.callCount(), 2)
  const item = await api.loadConversation(summary.id)
  assert.deepEqual(
    item.messages.map((m) => [m.role, m.text]),
    [
      ['customer', 'How much?'],
      ['note', 'Private note'],
    ],
  )
  rows[1].messages[0].message = 'Updated note'
  assert.notEqual((await api.get(row.id)).revision, item.revision)
  assert.equal(fetchMock.mock.callCount(), 6)
})

test('MCP history follows cursors, silent resolve requires an explicit silent flag', async () => {
  const calls: unknown[] = []
  let support = false
  const gateway = new Gateway({
    listTools: async () => ({
      tools: [
        {
          name: 'resolve_ticket',
          inputSchema: {
            properties: {
              ticketId: { type: 'string' },
              ...(support ? { silent: { type: 'boolean' } } : {}),
            },
          },
        },
      ],
    }),
    callTool: async (input: { arguments: { since?: string } }) => {
      calls.push(input)
      return {
        structuredContent: {
          messages: [],
          nextCursor: input.arguments.since ? null : 'next',
        },
      }
    },
  } as unknown as Client)
  await gateway.history(row.id)
  assert.equal(calls.length, 2)
  await assert.rejects(gateway.checkAction('resolve'), /lacks/)
  support = true
  await gateway.checkAction('resolve')
  await gateway.execute(row.id, 'resolve', '')
  assert.deepEqual(calls.at(-1), {
    name: 'resolve_ticket',
    arguments: { ticketId: row.id, silent: true },
  })
})

test('MCP rejects a response that describes a different ticket', async () => {
  const gateway = new Gateway({
    callTool: async () => ({
      structuredContent: {
        ...row,
        departmentId: 'support',
        lastActivityAt: row.date_changed,
      },
    }),
  } as unknown as Client)
  await assert.rejects(gateway.metadata('different'), /another ticket/)
})

test('connection probe only reads one filtered ticket page', async (t) => {
  const api = new LiveAgent('example.test', 'key')
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    assert.equal(url.pathname, '/api/v3/tickets')
    assert.equal(url.searchParams.get('_perPage'), '1')
    assert.equal(init.method ?? 'GET', 'GET')
    assert.deepEqual(JSON.parse(url.searchParams.get('_filters')!), [
      ['status', 'E', 'N'],
      ['departmentid', 'E', 'support'],
    ])
    return Response.json([])
  })
  await api.testConnection('support')
  assert.equal(fetchMock.mock.callCount(), 1)
})

test('larger queues use bounded MCP pages and avoid duplicate ticket IDs', async () => {
  const sizes: number[] = []
  const gateway = new Gateway({
    callTool: async ({
      arguments: a,
    }: {
      arguments: { limit: number; cursor?: string; departmentId: string }
    }) => {
      sizes.push(a.limit)
      assert.equal(a.departmentId, 'support')
      const start = a.cursor === 'second' ? 49 : a.cursor === 'third' ? 74 : 0
      return {
        structuredContent: {
          tickets: Array.from({ length: a.limit }, (_, i) => ({ id: String(i + start) })),
          nextCursor: a.cursor ? 'third' : 'second',
        },
      }
    },
  } as unknown as Client)
  const rows = await gateway.search('support', 75)
  assert.equal(new Set(rows.map((r) => r.id)).size, 75)
  assert.deepEqual(sizes, [50, 25, 1])
  await assert.rejects(gateway.search('support', 10001))
})

test('MCP lists 633 new and open tickets across 13 metadata pages without reading messages', async () => {
  let calls = 0
  const gateway = new Gateway({
    callTool: async ({
      name,
      arguments: a,
    }: {
      name: string
      arguments: { cursor?: string; limit: number; status: string[] }
    }) => {
      assert.equal(name, 'search_tickets')
      assert.deepEqual(a.status, ['new', 'open'])
      assert.equal(a.limit, 50)
      calls++
      const start = Number(a.cursor ?? 0)
      return {
        structuredContent: {
          tickets: Array.from({ length: Math.min(50, 633 - start) }, (_, i) => ({
            id: String(i + start),
            subject: 'Example',
            status: 'open',
            departmentId: 'support',
            lastActivityAt: '2026-01-02',
          })),
          nextCursor: start + 50 < 633 ? String(start + 50) : null,
          totalCount: 633,
        },
      }
    },
  } as unknown as Client)
  const counts: number[] = []
  const rows = await gateway.search('', 10000, (n) => counts.push(n))
  assert.equal(rows.length, 633)
  assert.equal(calls, 13)
  assert.equal(counts.at(-1), 633)
  assert.equal(rows[632].subject, 'Example')
})

test('repeating MCP cursors fail before reconciling a partial inbox', async () => {
  const gateway = new Gateway({
    callTool: async () => ({ structuredContent: { tickets: [{ id: 'one' }], nextCursor: 'stuck' } }),
  } as unknown as Client)
  await assert.rejects(gateway.search('', 10000), /Repeated/)
})

test('REST pages both queues and keeps loaded history for unchanged tickets', async (t) => {
  const api = new LiveAgent('example.test', 'key')
  const pages: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    assert.equal(url.pathname, '/api/v3/tickets')
    const status = JSON.parse(url.searchParams.get('_filters')!)[0][2]
    const page = Number(url.searchParams.get('_page'))
    pages.push(status + page)
    return Response.json(
      Array.from({ length: page === 1 ? 100 : 23 }, (_, i) => ({
        ...row,
        status,
        id: status + page + '_' + i,
      })),
    )
  })
  const cached = {
    ...row,
    source: 'liveagent' as const,
    id: 'N1_0',
    customer: 'Customer',
    department: 'support',
    messages: [{ role: 'customer' as const, text: 'loaded' }],
    revision: 'full',
    updatedAt: row.date_changed,
  }
  const rows = await api.list('support', new Map([[cached.id, cached]]))
  assert.equal(rows.length, 246)
  assert.deepEqual(pages, ['N1', 'N2', 'C1', 'C2'])
  assert.equal(rows.find((t) => t.id === cached.id)?.revision, 'full')
  assert.equal(rows.filter((t) => t.summaryOnly).length, 245)
})

test('long LiveAgent conversations load beyond ten pages and repeated cursors fail closed', async () => {
  let n = 0
  const gateway = new Gateway({
    callTool: async () => ({
      structuredContent: { messages: [], nextCursor: ++n === 15 ? null : String(n) },
    }),
  } as unknown as Client)
  await gateway.history(row.id)
  assert.equal(n, 15)
  const stuck = new Gateway({
    callTool: async () => ({ structuredContent: { messages: [], nextCursor: 'same' } }),
  } as unknown as Client)
  await assert.rejects(stuck.history(row.id), /whole conversation/)
})
