type Batch = { imported?: number; skipped?: number }
type Progress = { read: number; imported: number; skipped: number }
const limit = 1_900_000
// Keep at most one batch and one unfinished line in memory, even with multi-GB JSONL files.
export async function importConversationFile(
  file: Blob,
  name: string,
  submit: (rows: unknown[]) => Promise<Batch>,
  progress: (p: Progress) => void,
  signal: AbortSignal,
) {
  let bytes = 0,
    rows: unknown[] = []
  const stats = { read: 0, imported: 0, skipped: 0 }
  const encoder = new TextEncoder()
  const flush = async () => {
    signal.throwIfAborted()
    if (!rows.length) return
    const batch = await submit(rows)
    stats.imported += batch.imported ?? 0
    stats.skipped += batch.skipped ?? 0
    stats.read += rows.length
    progress({ ...stats })
    bytes = 0
    rows = []
  }
  const add = async (row: unknown) => {
    const size = encoder.encode(JSON.stringify(row)).length
    if (size > limit) throw Error('One ticket exceeds the 1.9 MB import limit.')
    if (rows.length === 64 || bytes + size > limit) await flush()
    rows.push(row)
    bytes += size
  }
  const parse = (line: string, n: number) => {
    try {
      return JSON.parse(line)
    } catch {
      throw Error('Invalid JSON on line ' + n + '.')
    }
  }
  if (name.toLowerCase().endsWith('.json')) {
    if (file.size > 16_000_000) throw Error('Use JSONL for exports larger than 16 MB.')
    const list = parse(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()), 1)
    if (!Array.isArray(list)) throw Error('Expected a JSON array of tickets.')
    for (const row of list) await add(row)
  } else {
    const stream = file.stream().getReader()
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let rest = '',
      n = 0
    try {
      for (;;) {
        signal.throwIfAborted()
        const { value, done } = await stream.read()
        const lines = (rest + decoder.decode(value, { stream: !done })).split('\n')
        rest = done ? '' : lines.pop()!
        if (rest.length > limit) throw Error('Use one ticket per JSONL line, up to 1.9 MB each.')
        for (const line of lines) {
          n++
          if (line.trim()) await add(parse(line, n))
        }
        if (done) break
      }
    } finally {
      await stream.cancel()
    }
  }
  await flush()
  if (!stats.read) throw Error('No tickets found in this file.')
  return stats
}
