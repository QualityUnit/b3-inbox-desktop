import { lstat, opendir } from 'node:fs/promises'
import { join } from 'node:path'

async function bytes(path: string, folder = false) {
  try {
    const stat = await lstat(path)
    if (stat.isFile()) return stat.size
    if (!folder || !stat.isDirectory()) return 0
    let total = 0
    for await (const entry of await opendir(path)) {
      if (entry.isFile()) total += await bytes(join(path, entry.name))
    }
    return total
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0
    throw error
  }
}
export async function accountBytes(root: string, id: string) {
  if (!/^[a-f0-9-]{36}$/i.test(id)) throw Error('Invalid account.')
  const base = join(root, id + '.sqlite')
  const [db, wal, shm, files, vault, staging] = await Promise.all([
    bytes(base),
    bytes(base + '-wal'),
    bytes(base + '-shm'),
    bytes(base + '.payloads', true),
    bytes(base + '.vault', true),
    bytes(base + '.vault.staging', true),
  ])
  return { database: db + wal + shm, files, vault: vault + staging }
}
export type AccountBytes = Awaited<ReturnType<typeof accountBytes>>
