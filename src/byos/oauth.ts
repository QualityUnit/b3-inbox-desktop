import { randomUUID } from 'node:crypto'
import { z } from 'zod'
const challenge = z.object({
  user_code: z.string().regex(/^[A-Z0-9-]{6,20}$/),
  device_code: z.string().min(1),
  interval: z.number().int().positive(),
  expires_in: z.number().int().positive(),
})
async function request(path: string, fields: Record<string, string>) {
  const r = await fetch('https://github.com/login/' + path, {
    method: 'POST',
    redirect: 'error',
    headers: { Accept: 'application/json' },
    body: new URLSearchParams(fields),
    signal: AbortSignal.timeout(15000),
  })
  if (!r.ok) throw Error('GitHub sign-in failed. Check your GitHub App settings.')
  return r.json()
}
export class RepoLogin {
  private pending?: {
    id: string
    client: string
    device: string
    expires: number
    next: number
    interval: number
    token?: string
  }
  async start(client: string) {
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(client)) throw Error('Enter the GitHub App client ID.')
    const data = challenge.parse(await request('device/code', { client_id: client }))
    const id = 'device:' + randomUUID(),
      interval = Math.max(data.interval, 5) * 1000
    this.pending = {
      id,
      client,
      device: data.device_code,
      expires: Date.now() + data.expires_in * 1000,
      next: Date.now() + interval,
      interval,
    }
    return { id, code: data.user_code }
  }
  private check(id: string) {
    const p = this.pending
    if (!p || id !== p.id || p.expires <= Date.now()) throw Error('Start GitHub sign-in again.')
    return p
  }
  async poll(id: string) {
    const p = this.check(id)
    if (p.token) return true
    if (p.next > Date.now()) return false
    p.next = Date.now() + p.interval
    const data = await request('oauth/access_token', {
      client_id: p.client,
      device_code: p.device,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    })
    if (data.error === 'authorization_pending') return false
    if (data.error === 'slow_down') {
      p.interval += 5000
      p.next = Date.now() + p.interval
      return false
    }
    if (!/^ghu_[a-zA-Z0-9_]{20,4096}$/.test(data.access_token || ''))
      throw Error('GitHub App access was denied or expired.')
    this.check(id).token = data.access_token
    return true
  }
  resolve(value: string) {
    if (!value.startsWith('device:')) return value
    const token = this.check(value).token
    if (!token) throw Error('Finish GitHub sign-in first.')
    return token
  }
}
