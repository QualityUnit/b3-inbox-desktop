import { test } from 'node:test'
import assert from 'node:assert/strict'
import { controlLease } from '../src/core/controlLease'
import { bundledCore } from '../src/knowledge/numeric'
const rust = !!bundledCore()
test('control expires on late heartbeat, time rollback, invalid clock and explicit revoke', () => {
  for (const t of [3500, NaN, Infinity, -1]) {
    const grant = controlLease('keyboard', 0, rust)
    assert.ok(grant.allow(1, 'keyboard'))
    assert.equal(grant.allow(t, 'pulse'), false)
    assert.equal(grant.allow(2, 'pointer'), false)
  }
  const grant = controlLease('pointer', 0, rust)
  assert.ok(grant.allow(1, 'pointer'))
  assert.equal(grant.allow(2, 'keyboard'), false)
  assert.equal(grant.allow(3, 'pointer'), false)
  const other = controlLease('keyboard', 0, rust)
  assert.ok(other.allow(4, 'keyboard'))
  other.close()
  assert.equal(other.allow(5, 'pulse'), false)
})
test('continuous heartbeats cannot extend a grant past five minutes', () => {
  const grant = controlLease('keyboard', 100, rust)
  for (let n = 100; n < 300100; n += 800) assert.ok(grant.allow(n, 'pulse'))
  assert.equal(grant.allow(300100, 'pulse'), false)
})
test('a required Rust gate fails closed when absent and enforces the event budget when present', () => {
  if (!rust) return assert.throws(() => controlLease('pointer', 0, true), /unavailable/)
  const grant = controlLease('keyboard', 0, true)
  for (let n = 0; n < 120; n++) assert.ok(grant.allow(n, 'pointer'))
  assert.equal(grant.allow(121, 'keyboard'), false)
  assert.equal(grant.allow(1200, 'pulse'), false)
})
