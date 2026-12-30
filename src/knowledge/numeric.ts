// Rust sees only account-local numeric term IDs and weights, never strings or SQLite handles.
declare const B3_NUMERIC_MODULE: string
let compiled: WebAssembly.Module | undefined
export function bundledCore() {
  if (typeof B3_NUMERIC_MODULE === 'undefined' || !B3_NUMERIC_MODULE) return
  try {
    return (compiled ??= new WebAssembly.Module(
      Uint8Array.from(atob(B3_NUMERIC_MODULE), (c) => c.charCodeAt(0)),
    ))
  } catch {
    // Respect runtimes that disallow Wasm. Keep the existing search and clustering implementations.
    return undefined
  }
}
type Numeric = {
  memory: WebAssembly.Memory
  buffer(n: number): number
  add(): void
  finish(): void
  nearest(): number
  cluster(width: number): number
}
export class NumericIndex {
  private readonly terms = new Map<string, number>()
  private readonly rows: number[] = []
  private readonly core: Numeric
  constructor(module: WebAssembly.Module) {
    this.core = new WebAssembly.Instance(module).exports as Numeric
  }
  private buffer(n: number) {
    if (n > 8000000) throw RangeError('Vector batch too large')
    const offset = this.core.buffer(n)
    return new Float64Array(this.core.memory.buffer, offset, n)
  }
  private write(values: Map<string, number>, learn: boolean) {
    const dest = this.buffer(values.size * 2)
    let pos = 0
    for (const [name, weight] of values) {
      let id = this.terms.get(name)
      if (id === undefined) {
        if (!learn) continue
        this.terms.set(name, (id = this.terms.size))
      }
      dest[pos++] = id
      dest[pos++] = weight
    }
    if (pos !== dest.length) this.buffer(pos)
  }
  add(id: number, values: Map<string, number>) {
    this.write(values, true)
    this.core.add()
    this.rows.push(id)
  }
  finish() {
    this.core.finish()
  }
  nearest(values: Map<string, number>) {
    this.write(values, false)
    const scores = this.buffer(this.core.nearest())
    const out = []
    for (let i = 0; i < scores.length; i += 2)
      out.push({ id: this.rows[scores[i]], score: scores[i + 1] })
    return out
  }
  cluster(rows: number[][]) {
    const width = rows[0]?.length ?? 0
    if (!width) return rows.map(() => 0)
    if (width > 24 || rows.some((r) => r.length !== width)) throw RangeError('Invalid projection')
    const data = this.buffer(rows.length * width)
    rows.forEach((v, i) => data.set(v, width * i))
    return Array.from(this.buffer(this.core.cluster(width)))
  }
}
