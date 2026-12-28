import { z } from 'zod'
const position = { x: z.number().min(0).max(1), y: z.number().min(0).max(1) }
export const inputEvent = z.union([
  z.strictObject({ op: z.enum(['down', 'move', 'up']), ...position }),
  z.strictObject({ op: z.literal('scroll'), ...position, key: z.enum(['+', '-']) }),
  z.strictObject({
    op: z.literal('key'),
    key: z.union([
      z.string().regex(/^[^\x00-\x1f\x7f-\x9f\ud800-\udfff]$/),
      z.enum(['Enter', 'Backspace', 'Tab', 'ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp', 'Delete']),
    ]),
  }),
])
export type InputEvent = z.infer<typeof inputEvent>
export type Access = 'pointer' | 'keyboard'
export type NativeInput = (op: string, x: number, y: number, key: string) => boolean
export class InputGate {
  private down = false
  private count = 0
  private since = 0
  private closed = false
  constructor(
    readonly access: Access,
    private inject: NativeInput,
  ) {}
  close() {
    this.closed = true
    if (this.down) this.inject('release', 0, 0, '')
    this.down = false
  }
  apply(raw: unknown, now: number) {
    if (this.closed) return false
    if (now - this.since >= 1000) {
      this.since = now
      this.count = 0
    }
    const result = inputEvent.safeParse(raw)
    if (++this.count > 120 || !result.success) return false
    const e = result.data
    if (e.op === 'key') return this.access === 'keyboard' && this.inject('key', 0, 0, e.key)
    if ((e.op === 'up' && !this.down) || (e.op === 'down' && this.down)) return false
    const sent = this.inject(
      e.op === 'move' && this.down ? 'drag' : e.op,
      e.x,
      e.y,
      e.op === 'scroll' ? e.key : '',
    )
    if (sent && (e.op === 'down' || e.op === 'up')) this.down = e.op === 'down'
    return sent
  }
}
