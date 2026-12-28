import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { Tasks } from '../src/core/tasks'
import { parseCommand, plan } from '../src/agents/commands'
import type { Settings } from '../src/types'
test('commands cannot address security controls or schedule customer actions', async () => {
  for (const bad of [
    'configure',
    'switchProvider',
    'export',
    'shell',
    'installPolicy',
    'phoneApprove',
    'approve',
    'send',
    'resolve',
    'schedule approve 60',
    'schedule resolve 60',
    'schedule send 60',
    'schedule index 0',
    'schedule index 5; rm',
  ])
    assert.throws(() =>
      parseCommand(
        ...((bad.startsWith('schedule ') ? ['schedule', bad.slice(9)] : [bad, '-']) as [string, string]),
      ),
    )
  assert.deepEqual(await plan({ provider: 'demo' } as Settings, 'schedule index 60'), {
    action: 'schedule',
    value: 'index 60',
  })
  assert.equal((await plan({ provider: 'demo' } as Settings, 'change password')).action, 'help')
})
test('scheduled jobs persist, skip missed ticks and respect pause during execution', async () => {
  const db = new DatabaseSync(':memory:')
  const first = new Tasks(db)
  first.set('sync', 0, 1)
  first.set('index', 10, 1)
  const second = new Tasks(db)
  assert.throws(() => second.set('send' as never, 5))
  assert.throws(() => second.set('sync', -1))
  let calls = 0
  const run = async () => {
    calls++
    return 'Done'
  }
  await second.tick(run, 600000)
  assert.equal(calls, 0)
  await second.tick(run, 10000000)
  await second.tick(run, 10000001)
  assert.equal(calls, 1)
  await second.tick(async (task) => {
    await second.tick(run, 20000000)
    second.set(task, 0)
    return 'done'
  }, 20000000)
  assert.equal(calls, 1)
  assert.equal(second.list().find((x) => x.task === 'index')?.minutes, 0)
  db.close()
})
test('agent proposals enforce calendar dates and the draft target bounds', () => {
  for (const range of ['2024-02-29 2024-02-29', '2020-03-01 2020-03-31'])
    assert.equal(parseCommand('range', range).value, range)
  for (const range of [
    '2023-02-29 2023-03-01',
    '2020-02-01 2020-01-01',
    '2020-01-01 9999-12-31',
    '2020-01-01',
  ])
    assert.throws(() => parseCommand('range', range))
  for (const count of ['0', '1', '100']) assert.equal(parseCommand('target', count).value, count)
  for (const count of ['-1', '00', '101', '2.3', '2e1']) assert.throws(() => parseCommand('target', count))
})
