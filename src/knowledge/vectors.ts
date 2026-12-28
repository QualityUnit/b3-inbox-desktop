import { Matrix, SVD } from 'ml-matrix'
import type { Example } from './topics'

export type Blocks = { topics?: number[][]; map?: number[][] }
export type Fit = (kind: keyof Blocks, matrix: Matrix, k: number) => number[][]
export const fit: Fit = (kind, matrix, k) => {
  const svd = new SVD(matrix, { autoTranspose: true })
  const axes = svd.diagonal.slice(0, k),
    left = svd.leftSingularVectors
  return Array.from({ length: matrix.rows }, (_, i) => {
    const a = axes.map((s, j) => left.get(i, j) * s)
    const norm = Math.hypot(...a)
    return kind === 'map' && norm < 1e-8 ? axes.map(() => 0) : a.map((v) => v / (norm || 1))
  })
}
// Both SVDs depend on the complete ordered corpus. Ignore local IDs, never the text or group.
export async function corpusKey(input: Example[], mode: 'map' | 'topics') {
  const bytes = new TextEncoder().encode(
    JSON.stringify(['b3-lsa-v1', mode, input.map((t) => [t.subject, t.text, t.group])]),
  )
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, '0')).join('')
}
export function reuse(blocks: Blocks, calculate: Fit = fit): Fit {
  return (kind, matrix, k) => {
    const existing = blocks[kind]
    const width = Math.min(k, matrix.rows, matrix.columns)
    if (existing?.length === matrix.rows && existing.every((row) => row.length === width))
      return existing
    return (blocks[kind] = calculate(kind, matrix, k))
  }
}
