import test from 'node:test'
import assert from 'node:assert/strict'
import { SnapshotFeed, mergeFeed } from '../src/core/feed'
import { draftRequest } from '../src/team/request'
import type { Snapshot, Item } from '../src/types'
test('feed handles missed messages, removals, reordering and scope changes', () => {
  const feed = new SnapshotFeed()
  const rows = Array.from(
    { length: 500 },
    (_, id) =>
      ({ id: String(id), version: 1, messages: [{ role: 'customer', text: 'private body' }] }) as Item,
  )
  const snapshot = { accountId: 'A', projectId: 'P', items: rows } as Snapshot
  const first = mergeFeed(undefined, feed.poll('', snapshot)!)
  assert.equal(feed.poll(first.stamp, { ...snapshot, items: rows.slice() }), null)
  const update = feed.poll(first.stamp, { ...snapshot, notice: 'hello' })!
  assert(!JSON.stringify(update).includes('private body'))
  const second = mergeFeed(first, update)
  assert.equal(second.snapshot.items, first.snapshot.items)
  const items = rows.slice(0, -1)
  items[2] = { ...items[2], version: 2 }
  const delta = feed.poll(second.stamp, { ...snapshot, items })!
  assert('changes' in delta && delta.changes.length === 1)
  assert.throws(() => mergeFeed(first, delta))
  assert.deepEqual(mergeFeed(second, delta).snapshot.items, items)
  const missed = feed.poll(second.stamp, { ...snapshot, items })!
  assert('snapshot' in missed)
  const reordered = feed.poll(missed.stamp, { ...snapshot, items: [...items].reverse() })!
  assert('snapshot' in reordered)
  assert('snapshot' in feed.poll(reordered.stamp, { ...snapshot, accountId: 'B' })!)
})
test('retry a transient read once, respect throttling and never replay writes', async () => {
  for (const [read, status, attempts] of [
    [true, 503, 2],
    [true, 401, 1],
    [true, 429, 1],
    [false, 503, 1],
    [true, 409, 1],
  ] as const) {
    let calls = 0
    await draftRequest(
      read,
      async () => new Response('', { status: ++calls === 1 ? status : 200 }),
      async () => {},
    )
    assert.equal(calls, attempts)
  }
  let calls = 0
  const disconnected = async () => {
    calls++
    throw new TypeError('network')
  }
  await assert.rejects(draftRequest(false, disconnected))
  assert.equal(calls, 1)
  await assert.rejects(draftRequest(true, disconnected, async () => {}))
  assert.equal(calls, 3)
})
test('account footprint is limited to managed files for the requested account', async (t) => {
  const { accountBytes } = await import('../src/storage/size')
  const fs = await import('node:fs/promises')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const { randomUUID } = await import('node:crypto')
  const base = await fs.mkdtemp(join(tmpdir(), 'b3-size-'))
  t.after(() => fs.rm(base, { recursive: true, force: true }))
  const id = randomUUID()
  const name = join(base, id + '.sqlite')
  await fs.writeFile(name, 'data')
  await fs.writeFile(name + '-wal', 'log')
  await fs.writeFile(join(base, randomUUID() + '.sqlite'), 'other')
  await fs.mkdir(name + '.vault')
  await fs.mkdir(name + '.payloads')
  await fs.writeFile(join(name + '.vault', 'key'), 'key')
  await fs.writeFile(join(name + '.payloads', 'id'), 'file')
  assert.deepEqual(await accountBytes(base, id), { database: 7, files: 4, vault: 3 })
  await assert.rejects(accountBytes(base, '../root'))
})

test('native provider paths are portable and reject remote or shell paths', async () => {
  const { executablePath } = await import('../src/agents/path')
  assert(executablePath('C:/Program Files/Codex/CODEX.EXE', 'codex', 'win32'))
  assert(executablePath(String.raw`C:\Users\Me\bin\claude.exe`, 'claude', 'win32'))
  assert(executablePath('/home/me/.local/bin/claude', 'claude', 'linux'))
  for (const s of [
    '//host/share/codex.exe',
    'C:codex.exe',
    'C:/bin/codex.cmd',
    'C:/codex.exe:other',
    'C:/claude.exe',
  ])
    assert(!executablePath(s, 'codex', 'win32'))
  assert(!executablePath('/tmp/unrelated', 'codex', 'darwin'))
})
test('large inbox summaries preserve first reply and trend sources without sending full history', async () => {
  const { preview } = await import('../src/core/feed')
  const { pair } = await import('../src/knowledge/samples')
  const item = {
    id: 'a',
    subject: 'test',
    department: 'help',
    messages: ['customer', 'customer', 'agent', 'note', 'customer', 'agent'].map((role, i) => ({
      role,
      text: 'message ' + i,
    })),
    chat: [{ role: 'user', text: 'edits' }],
    evidence: [{ title: 'internal', text: 'example', path: 'docs' }],
  } as Item
  const summary = preview(item)
  assert(summary.previewOnly)
  assert.deepEqual(pair(item), pair(summary))
  assert.equal(summary.messages.findLast((m) => m.role === 'customer')?.text, 'message 4')
  assert.equal(summary.messages.at(-1)?.text, 'message 5')
  assert.equal(summary.messages.length, 5)
  assert.equal(summary.evidence.length + summary.chat.length, 0)
  assert.equal(item.messages.length, 6)
})

test('the first, middle and last records are reachable in million-row queues', async () => {
  const { rowWindow, rowHeight } = await import('../src/ui/useRows')
  for (const count of [81, 10000, 250000, 1000000]) {
    const h = 690
    const first = rowWindow(count, h, 0)
    const track = first.above + (first.end - first.start) * rowHeight + first.below
    assert(track <= 24000000)
    assert.equal(first.start, 0)
    for (const fraction of [0, 0.25, 0.5, 0.75, 1]) {
      const { start, end, above, below } = rowWindow(count, h, (track - h) * fraction)
      assert.equal(above + (end - start) * rowHeight + below, track)
      assert(start <= Math.floor(count * fraction) && end >= Math.floor(count * fraction))
      assert(end - start < 24)
      if (fraction === 1) {
        assert.equal(end, count)
        assert.equal(below, 0)
      }
    }
  }
})

test('moving an account to an organization starts a fresh feed even when account IDs stay unchanged', () => {
  const feed = new SnapshotFeed()
  const local = { projectId: 'one', accountId: 'two', workspaceId: '', items: [] } as unknown as Snapshot
  const baseline = mergeFeed(undefined, feed.poll('', local)!)
  const moved = feed.poll(baseline.stamp, { ...local, workspaceId: 'alpha' })!
  assert('snapshot' in moved)
  const patch = feed.poll(moved.stamp, { ...local, workspaceId: 'alpha', notice: 'connected' })!
  assert('changes' in patch)
  assert.throws(() => mergeFeed({ ...baseline, stamp: moved.stamp }, patch), /Workspace changed/)
})
