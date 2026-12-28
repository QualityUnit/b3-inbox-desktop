import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { Gateway } from '../src/connectors/mcp'
import { LiveAgent } from '../src/connectors/live'
import { Service, type Dependencies } from '../src/core/service'
import { departmentLabels, departmentName, findDepartment } from '../src/core/departments'

test('LiveAgent department names from MCP and REST are normalized without changing IDs', async (t) => {
  const gateway = new Gateway({
    callTool: async ({ name }: { name: string }) => {
      assert.equal(name, 'list_departments')
      return { structuredContent: { departments: [{ id: 'd1', name: ' Billing ' }] } }
    },
  } as unknown as Client)
  assert.deepEqual(await gateway.departments(), [{ id: 'd1', name: 'Billing' }])
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    assert.equal(url.pathname, '/api/v3/departments')
    const n = Number(url.searchParams.get('_page'))
    return Response.json(
      Array.from({ length: n === 1 ? 100 : 1 }, (_, i) => ({
        department_id: 'd' + n + '_' + i,
        name: 'Team ' + i,
      })),
    )
  })
  const rows = await new LiveAgent('example.test', 'test').departments()
  assert.equal(rows.length, 101)
  assert.deepEqual(rows.at(-1), { id: 'd2_0', name: 'Team 0' })
})
test('department names resolve unique commands and disambiguate duplicated labels', () => {
  const names = departmentLabels([
    { id: 'd1', name: 'Support' },
    { id: 'd2', name: 'Support' },
    { id: 'd3', name: 'Billing' },
  ])
  assert.equal(departmentName(names, 'd1'), 'Support (d1)')
  assert.equal(departmentName(names, 'constructor'), 'constructor')
  assert.equal(findDepartment(Object.keys(names), names, 'billing'), 'd3')
  assert.equal(findDepartment(Object.keys(names), names, 'Support'), undefined)
  assert.equal(findDepartment(Object.keys(names), names, 'd2'), 'd2')
})
test('names survive restart, are scoped to a connection and a directory failure does not hide tickets', async (t) => {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  let requests = 0
  const deps: Dependencies = {
    encrypt: (v) => v,
    decrypt: (v) => v,
    connect: (host) => ({
      async departments() {
        requests++
        if (host !== 'https://first.example') throw Error('Not available')
        return [{ id: 'd1', name: 'Billing' }]
      },
      async testConnection() {},
      async act() {
        throw Error('No action')
      },
      async list() {
        return [
          {
            id: 'one',
            subject: 'test',
            source: 'liveagent',
            customer: 'test',
            department: 'd1',
            messages: [],
            updatedAt: '2026-01-02',
            revision: 'one',
          },
        ]
      },
    }),
    async generate() {
      throw Error('No generation')
    },
  }
  const service = new Service(db, deps)
  service.configure(
    {
      ...service.settings,
      host: 'https://first.example',
      mode: 'liveagent',
      key: 'test',
      target: 0,
      provider: 'codex',
    },
    true,
  )
  await service.sync()
  await service.sync()
  assert.equal(requests, 1)
  const restored = new Service(db, deps)
  assert.equal((await restored.snapshot()).departmentNames.d1, 'Billing')
  restored.configure({ ...restored.settings, host: 'https://next.example', key: 'test2' }, true)
  await restored.sync()
  const snap = await restored.snapshot()
  assert.deepEqual(snap.departmentNames, {})
  assert.equal(snap.items[0].department, 'd1')
})
