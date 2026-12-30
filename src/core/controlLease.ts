import { bundledCore } from '../knowledge/numeric'
import type { Access } from './assistance'
declare const B3_RUST_REMOTE: boolean

type Engine = {
  lease_begin(keyboard: number, now: number): number
  lease_check(now: number, action: number): number
}

// Each approved grant gets fresh memory. A failed Rust check never retries in JS.
export function controlLease(
  access: Access,
  start: number,
  required = typeof B3_RUST_REMOTE !== 'undefined' && B3_RUST_REMOTE,
) {
  let engine: Engine | undefined
  if (required) {
    const module = bundledCore()
    if (module) engine = new WebAssembly.Instance(module).exports as Engine
    if (!engine || !engine.lease_begin(Number(access === 'keyboard'), start))
      throw Error('Control unavailable. Screen sharing stays view only.')
  }
  let pulse = start,
    last = start,
    open = Number.isFinite(start) && start >= 0
  return {
    allow(now: number, action: 'check' | 'pulse' | 'pointer' | 'keyboard' = 'check') {
      if (!open) return false
      open = false
      if (
        !Number.isFinite(now) ||
        now < last ||
        now - start >= 300000 ||
        now - pulse >= 3500 ||
        (action === 'keyboard' && access !== 'keyboard')
      )
        return false
      try {
        if (engine && !engine.lease_check(now, { check: 0, pulse: 1, pointer: 2, keyboard: 3 }[action]))
          return false
      } catch {
        return false
      }
      last = now
      if (action === 'pulse') pulse = now
      return (open = true)
    },
    close() {
      open = false
      try {
        engine?.lease_check(last, 4)
      } catch {}
      engine = undefined
    },
  }
}
