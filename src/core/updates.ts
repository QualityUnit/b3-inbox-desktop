import { createHash, createPublicKey, verify } from 'node:crypto'
import { mkdtemp, open, rm, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'

export function archiveName() {
  const platform = ({ darwin: 'macos', win32: 'windows', linux: 'linux' } as Record<string, string>)[
    process.platform
  ]
  if (!platform || !['x64', 'arm64'].includes(process.arch)) throw Error('Unsupported desktop target')
  return 'b3-inbox-' + platform + '-' + process.arch + (platform === 'linux' ? '.tar.gz' : '.zip')
}
const version = z.string().regex(/^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/)
export function newer(candidate: string, installed: string) {
  const a = version.parse(candidate).split('.').map(Number)
  const b = version.parse(installed).split('.').map(Number)
  return (a[0] - b[0] || a[1] - b[1] || a[2] - b[2]) > 0
}
async function download(url: string, limit: number, consume: (bytes: Uint8Array) => Promise<void>) {
  const response = await fetch(url, {
    redirect: 'error',
    credentials: 'omit',
    signal: AbortSignal.timeout(limit > 4096 ? 180000 : 15000),
  })
  if (response.status !== 200 || !response.body) throw Error('Update unavailable')
  let size = 0
  const reader = response.body.getReader()
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > limit) throw Error('Update exceeds size limit')
      await consume(value)
    }
    if (!size) throw Error('Empty download')
  } finally {
    await reader.cancel().catch(() => {})
  }
}
async function small(url: string, size: number) {
  const chunks: Buffer[] = []
  await download(url, size, async (b) => {
    chunks.push(Buffer.from(b))
  })
  return Buffer.concat(chunks)
}
export async function checkRelease(origin: string, pinned: string, installed: string) {
  const url = new URL(origin)
  if (url.protocol !== 'https:' || url.origin !== origin) throw Error('Expected HTTPS update origin')
  const name = archiveName()
  const source = origin + '/' + name
  const data = await small(source + '.json', 4096)
  const signature = await small(source + '.sig', 64)
  const key = createPublicKey({ key: Buffer.from(pinned, 'base64'), format: 'der', type: 'spki' })
  if (
    key.asymmetricKeyType !== 'ed25519' ||
    signature.length !== 64 ||
    !verify(null, data, key, signature)
  )
    throw Error('Invalid release signature')
  const manifest = z
    .strictObject({ file: z.literal(name), version, sha256: z.string().regex(/^[a-f0-9]{64}$/) })
    .parse(JSON.parse(data.toString('utf8')))
  if (!newer(manifest.version, installed)) return
  return {
    version: manifest.version,
    async stage(parent: string) {
      const dir = await mkdtemp(join(parent, 'b3-update-'))
      const tmp = join(dir, 'archive.partial')
      try {
        const handle = await open(tmp, 'wx', 0o600)
        const digest = createHash('sha256')
        try {
          await download(source, 512 * 1024 * 1024, async (chunk) => {
            digest.update(chunk)
            await handle.writeFile(chunk)
          })
          await handle.sync()
        } finally {
          await handle.close()
        }
        if (digest.digest('hex') !== manifest.sha256)
          throw Error('Archive does not match signed release')
        await writeFile(join(dir, name + '.sig'), signature, { flag: 'wx' })
        await writeFile(join(dir, name + '.json'), data, { flag: 'wx' })
        const file = join(dir, name)
        await rename(tmp, file)
        return file
      } catch (e) {
        await rm(dir, { recursive: true, force: true })
        throw e
      }
    },
  }
}
