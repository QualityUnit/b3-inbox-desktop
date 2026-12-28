import { lstatSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

// Never follow a source directory, configured storage path or renderer-supplied path.
const managed =
  /^(?:inbox|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})\.sqlite(?:-(?:wal|shm|journal)|\.vault(?:\.staging)?|\.payloads)?$/i
export function eraseProfile(root: string) {
  if (!lstatSync(root).isDirectory()) throw Error('Invalid profile directory')
  const entries = readdirSync(root).filter((name) => managed.test(name))
  // Keep the registry until the account files have been removed.
  for (const name of entries.sort(
    (a, b) => Number(a.startsWith('inbox.')) - Number(b.startsWith('inbox.')),
  )) {
    rmSync(join(root, name), { recursive: true, force: true, maxRetries: 3 })
  }
  if (readdirSync(root).some((name) => managed.test(name))) throw Error('Local removal incomplete')
}
