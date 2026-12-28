import { z } from 'zod'
import type { Blocks } from '../knowledge/vectors'
import type { Team } from './client'
import { accessFor } from '../security'
const matrix = z
  .array(z.array(z.number().min(-1).max(1)).min(1).max(24))
  .min(1)
  .max(2000)
const schema = z.strictObject({ topics: matrix.optional(), map: matrix.optional() })
function validate(input: unknown) {
  const blocks = schema.parse(input)
  if (!blocks.map && !blocks.topics) throw Error('Missing vectors')
  for (const rows of Object.values(blocks)) {
    for (const row of rows) {
      const norm = Math.hypot(...row)
      if (row.length !== rows[0].length || (norm !== 0 && Math.abs(norm - 1) > 0.0001))
        throw Error('Invalid vector')
    }
  }
  return blocks
}
// Signed knowledge records allow 50,000 plaintext characters. Store bounded Float32 pages.
export function encode(input: Blocks) {
  const blocks = validate(input)
  const pages: string[] = []
  const shapes = []
  for (const kind of ['topics', 'map'] as const) {
    const rows = blocks[kind]
    if (!rows) continue
    shapes.push([kind, rows.length, rows[0].length])
    const bytes = Buffer.alloc(rows.length * rows[0].length * 4)
    let offset = 0
    for (const row of rows) for (const v of row) offset = bytes.writeFloatLE(v, offset)
    for (let i = 0; i < bytes.length; i += 36000)
      pages.push(bytes.subarray(i, i + 36000).toString('base64'))
  }
  return [JSON.stringify(shapes), ...pages]
}
export function decode(pages: string[]): Blocks {
  const shapes = z
    .array(
      z.tuple([
        z.enum(['map', 'topics']),
        z.number().int().min(1).max(2000),
        z.number().int().min(1).max(24),
      ]),
    )
    .min(1)
    .max(2)
    .parse(JSON.parse(pages[0]))
  const blocks: Blocks = {}
  let page = 1
  for (const [kind, n, width] of shapes) {
    if (blocks[kind]) throw Error('Duplicate matrix')
    const length = n * width * 4
    const parts = []
    for (let i = 0; i < length; i += 36000) {
      const raw = pages[page++]
      const bytes = Buffer.from(raw, 'base64')
      if (bytes.length !== Math.min(36000, length - i) || bytes.toString('base64') !== raw)
        throw Error('Invalid vector page')
      parts.push(bytes)
    }
    const data = Buffer.concat(parts)
    blocks[kind] = Array.from({ length: n }, (_, i) =>
      Array.from({ length: width }, (_, j) => data.readFloatLE((i * width + j) * 4)),
    )
  }
  if (page !== pages.length) throw Error('Unexpected vector pages')
  return validate(blocks)
}
export async function exchangeVectors(
  team: Team,
  department: string,
  key: string,
  input: Blocks | undefined,
  enabled: () => boolean,
) {
  const ch = team.channel
  if (
    !ch ||
    team.mode !== 'cloud' ||
    !department ||
    department !== team.department ||
    !enabled() ||
    !/^[a-f0-9]{64}$/.test(key)
  )
    throw Error('Vector sharing unavailable')
  const policy = ch.policy
  const guard = () => {
    if (!enabled() || ch.policy !== policy || !policy.allowExport) throw Error('Vector sharing disabled')
  }
  guard()
  const publish = accessFor(policy, ch.trust.keys.device.id, ch.scope).role === 'publisher'
  const prefix = 'vectors/v1/' + key + '/'
  if (input) {
    if (!publish) throw Error('Publisher permission required')
    const pages = encode(input)
    // Publish the manifest last. Retry partial uploads without replacing immutable records.
    const existing = await team.vectorPages(prefix, pages.length)
    for (const i of [...pages.keys()].slice(1).concat(0)) {
      guard()
      if (existing.has(i)) {
        if (existing.get(i) !== pages[i]) throw Error('Vector version conflict')
        continue
      }
      await team.knowledge(prefix + i, false, pages[i], guard)
    }
    return { publish: false }
  }
  const found = await team.vectorPages(prefix, 13)
  guard()
  if (!found.has(0)) return { publish }
  return { blocks: decode(Array.from({ length: found.size }, (_, i) => found.get(i)!)), publish: false }
}
