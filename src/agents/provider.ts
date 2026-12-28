import { planExtra } from './extra'
import { binaries } from './catalog'
import type { Settings } from '../types'
import { plan as claude } from './claude'
import { plan as codex } from './codex'
export function planWithProvider(s: Settings, input: string, task: string) {
  switch (s.provider) {
    case 'kiro':
    case 'gemini':
    case 'opencode':
      return planExtra(s.provider, s[`${s.provider}Path`] || binaries[s.provider], input, task)
    case 'codex':
      return codex(s.codexPath || 'codex', input, task)
    case 'claude':
      return claude(s.claudePath || 'claude', input, task)
    default:
      throw Error('Select a supported AI provider.')
  }
}
