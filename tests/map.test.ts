import { test } from 'node:test'
import assert from 'node:assert/strict'
import { inside } from '../src/knowledge/plot'
import { project } from '../src/knowledge/map'
const row = (id: number, subject = 'Refund') => ({ id: String(id), subject, group: '', text: '' })
test('map is deterministic and keeps identical drafts separately selectable', () => {
  assert.deepEqual(project([]), [])
  const input = [
    row(0),
    row(1, 'Money back'),
    row(2, 'Reset password'),
    row(3, 'Forgot password'),
    row(4, ''),
  ]
  const points = project(input)
  assert.deepEqual(points, project(input.reverse()))
  assert.equal(points[0].label, 'Refunds')
  assert.equal(points[1].label, 'Refunds')
  assert.equal(points[2].label, 'Password recovery')
  assert.equal(points[4].label, 'Ungrouped')
  const dist = (i: number, j: number) => Math.hypot(points[i].x - points[j].x, points[i].y - points[j].y)
  assert.ok(dist(0, 1) < dist(0, 2))
})
test('box selection includes edges and works in reverse', () => {
  const a = { x: 22, y: 15 },
    b = { x: 8, y: 4 }
  assert.ok(inside(a, b, a))
  assert.ok(inside({ x: 10, y: 14 }, a, b))
  assert.ok(!inside({ x: 10, y: 16 }, a, b))
})
test('two thousand identical points stay inside plot without overlaps', () => {
  const points = project(Array.from({ length: 2000 }, (_, i) => row(i)))
  assert.equal(new Set(points.map((p) => [p.x, p.y].join())).size, 2000)
  assert.ok(points.every((p) => inside(p, { x: 8, y: 8 }, { x: 592, y: 372 })))
})
import { bubbles } from '../src/knowledge/plot'
test('bubble area follows count while position follows members on the same timeline scale', () => {
  const points = Array.from({ length: 4 }, (_, i) => ({
    id: String(i),
    label: 'Refund',
    x: 120 + i * 60,
    y: 120,
  }))
  const a = bubbles(points.slice(0, 1), 4)[0],
    b = bubbles(points, 4)[0]
  assert.equal(b.r ** 2, 4 * a.r ** 2)
  assert.equal(b.x, 210)
  assert.equal(b.y, a.y)
})
