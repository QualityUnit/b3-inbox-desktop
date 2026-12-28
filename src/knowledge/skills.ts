import {
  lstatSync,
  mkdirSync,
  openSync,
  closeSync,
  constants,
  fstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs'
import { isAbsolute, join } from 'node:path'

export interface SharedSkill {
  name: string
  description: string
  body: string
  audience: 'company' | 'department'
  department: string
}

const slug = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const sensitive = [
  /[^\s@]@[^\s@.]+\.[^\s@]+/u,
  /\b[A-Z]{3}-[A-Z]{5}-\d{3}\b/i,
  /(?:\+?\d[ ().-]*){9,}/,
  /\b(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|eyJ)[\w.-]{8,}/i,
  /(?:api[ _-]?key|password|secret|token|authorization|cookie)\s*[:=]|bearer\s+\S+|-----BEGIN .*PRIVATE KEY/i,
  /^(?:from|to|cc|bcc|subject|customer|agent|ticket|message-id|reply-to|date):/im,
  /"(?:messages|customer|ticket_id|ticketId)"\s*:/i,
]
const unsafe =
  /[\u0000-\u0008\u000b-\u001f\u007f]|^\s*(?:```|~~~|#!|<\?)|<\/?[a-z!]|javascript:|data:text|!\[|^---\s*$/im

export function validate(input: SharedSkill): SharedSkill {
  const name = input.name.trim().toLowerCase().replace(/ +/g, '-')
  const description = input.description.trim()
  const department = input.department.trim()
  const audience = input.audience
  const body = input.body.replace(/\r\n/g, '\n').trim()
  if (!slug.test(name) || name.length > 64 || /^(con|prn|aux|nul|com\d|lpt\d)$/.test(name))
    throw Error('Use a short skill name with English letters, numbers and single hyphens.')
  if (
    !description ||
    description.length > 1024 ||
    /[\r\n]/.test(description) ||
    !body ||
    body.length > 12000
  )
    throw Error('Enter a single-line description and a skill of up to 12,000 characters.')
  if (
    audience === 'company'
      ? department !== ''
      : audience !== 'department' || !department || department.length > 100 || /[\r\n]/.test(department)
  )
    throw Error('Select a company scope or specify one department.')
  for (const value of [name, description, body, department]) {
    if (sensitive.some((rule) => rule.test(value)))
      throw Error('Remove customer details, ticket content and secrets before sharing.')
    if (unsafe.test(value)) throw Error('Use plain guidance without markup, code blocks or metadata.')
  }
  return { name, description, department, audience, body }
}

// A deliberately narrow YAML subset. Never deserialize executable YAML tags, run tools,
// follow linked files or load instructions from sibling scripts.
function encode(s: SharedSkill) {
  return [
    '---',
    'name: ' + s.name,
    'description: ' + JSON.stringify(s.description),
    'metadata:',
    '  version: "1"',
    '  approval: "manually-curated"',
    '  audience: ' + JSON.stringify(s.audience),
    '  department: ' + JSON.stringify(s.department),
    '---',
    '',
    s.body,
    '',
  ].join('\n')
}

function directory(root: string) {
  if (!isAbsolute(root) || !lstatSync(root).isDirectory())
    throw Error('Choose an existing folder without symlinks.')
  return realpathSync(root)
}

export function publishSkill(root: string, skill: SharedSkill): string {
  const s = validate(skill)
  const folder = join(directory(root), s.name)
  // Creating the directory exclusively also rejects an existing symlink or an unrelated skill.
  mkdirSync(folder, { mode: 0o700 })
  const file = join(folder, 'SKILL.md')
  writeFileSync(file, encode(s), { flag: 'wx', mode: 0o600 })
  return file
}

function decode(source: string, name: string) {
  const normalized = source.replace(/\r\n/g, '\n')
  const lines = normalized.split('\n')
  const s = validate({
    name,
    description: JSON.parse(lines[2].slice('description: '.length)),
    audience: JSON.parse(lines[6].slice('  audience: '.length)),
    department: JSON.parse(lines[7].slice('  department: '.length)),
    body: lines.slice(10).join('\n'),
  })
  if (encode(s) !== normalized) throw Error('Unsupported or unapproved skill metadata.')
  return s
}

export function readSkills(
  root: string,
  scope: { company: boolean; department: string },
): { title: string; text: string; path: string }[] {
  const result: { title: string; text: string; path: string }[] = []
  if (!root) return result
  const base = directory(root)
  for (const name of readdirSync(base).sort()) {
    if (!slug.test(name) || name.length > 64) continue
    const folder = join(base, name)
    const file = join(folder, 'SKILL.md')
    try {
      if (!lstatSync(folder).isDirectory() || !lstatSync(file).isFile()) continue
      const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW)
      try {
        const stat = fstatSync(fd)
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > 65536) continue
        const s = decode(readFileSync(fd, 'utf8'), name)
        if (s.audience === 'company' ? scope.company === true : s.department === scope.department) {
          result.push({
            title: name,
            text: s.description + '\n\n' + s.body,
            path: 'Skills/' + name + '/SKILL.md',
          })
        }
      } finally {
        closeSync(fd)
      }
    } catch {
      /* Ignore incomplete syncs, invalid files and unapproved third-party formats. */
    }
  }
  return result
}
