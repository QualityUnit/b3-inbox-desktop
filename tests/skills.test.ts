import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import {
  realpathSync,
  mkdtempSync,
  rmSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  symlinkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { publishSkill, readSkills, type SharedSkill } from '../src/knowledge/skills.ts'

const rule: SharedSkill = {
  name: 'Trial extensions',
  description: 'Use for trial extensions',
  body: 'Ask how many days are needed.',
  audience: 'department',
  department: 'Sales',
}
function directory(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'skills-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  return realpathSync(root)
}
test('portable scoped skills require exact department or company opt-in', (t) => {
  const root = directory(t)
  const file = publishSkill(root, rule)
  assert.equal(file, join(root, 'trial-extensions', 'SKILL.md'))
  assert.match(readFileSync(file, 'utf8'), /^---\nname: trial-extensions\ndescription:/)
  publishSkill(root, { ...rule, name: 'General', audience: 'company', department: '' })
  assert.deepEqual(readSkills(root, { company: false, department: 'Sales' }), [
    {
      title: 'trial-extensions',
      text: rule.description + '\n\n' + rule.body,
      path: 'Skills/trial-extensions/SKILL.md',
    },
  ])
  assert.deepEqual(
    readSkills(root, { company: true, department: 'Other' }).map((s) => s.title),
    ['general'],
  )
  assert.deepEqual(readSkills(root, { company: false, department: '' }), [])
  assert.throws(() => publishSkill(root, { ...rule, body: 'Replace existing' }))
  assert.ok(readFileSync(file, 'utf8').includes(rule.body))
})
test('rejects inappropriate exports', (t) => {
  const root = directory(t)
  for (const patch of [
    { name: '../outside' },
    { description: 'x@y.example' },
    { body: 'ABC-ABCDE-123' },
    { body: 'password: hidden' },
    { department: '' },
    { body: 'Subject: Hello' },
    { body: '<script>alert(1)</script>' },
    { body: 'Call +1 415 555 0199' },
  ]) {
    assert.throws(() => publishSkill(root, { ...rule, ...patch }))
  }
})
test('malformed, unapproved and symlinked skills are never loaded', (t) => {
  const root = directory(t)
  const file = publishSkill(root, rule)
  const data = readFileSync(file, 'utf8')
  const other = directory(t)
  const elsewhere = publishSkill(other, { ...rule, name: 'hidden' })
  mkdirSync(join(root, 'hidden'))
  symlinkSync(elsewhere, join(root, 'hidden', 'SKILL.md'))
  symlinkSync(join(other, 'hidden'), join(root, 'redirect'))
  assert.throws(() => publishSkill(root, { ...rule, name: 'redirect' }))
  for (const content of [
    data.replace('manually-curated', 'pending'),
    data.replace('version: "1"', 'version: "2"'),
    data + 'customer@example.com\n',
    'malformed',
  ]) {
    writeFileSync(file, content)
    assert.deepEqual(readSkills(root, { department: 'Sales', company: true }), [])
  }
})
