import { authorizationCode } from './pkce'
import { z } from 'zod'
import type { Grant } from './liveOAuth'

const scope = 'read tickets:write'
const port = 47386
const redirect = 'http://127.0.0.1:' + port + '/zendesk'
function origin(host: string) {
  const url = new URL(host)
  if (
    !/^https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.zendesk\.com$/.test(url.origin) ||
    url.href !== url.origin + '/'
  )
    throw Error('Use your Zendesk HTTPS origin.')
  return url.origin
}
async function exchange(host: string, client: string, grant: Record<string, string>): Promise<Grant> {
  const response = await fetch(origin(host) + '/oauth/tokens', {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ client_id: client, ...grant }),
  })
  if (!response.ok) throw Error('Zendesk sign-in failed. Check the client settings and reconnect.')
  const result = z
    .object({
      access_token: z.string().min(1),
      refresh_token: z.string().min(1).optional(),
      expires_in: z.number().positive().optional(),
      token_type: z.string().regex(/^bearer$/i),
    })
    .safeParse(await response.json().catch(() => null))
  if (!result.success) throw Error('Invalid Zendesk token response.')
  const data = result.data
  return {
    host,
    client,
    access: data.access_token,
    refresh: data.refresh_token ?? grant.refresh_token,
    expires: data.expires_in ? Date.now() + 1000 * data.expires_in : Number.MAX_SAFE_INTEGER,
  }
}
export async function renewZendesk(auth: Grant) {
  if (auth.expires > Date.now() + 60000) return auth
  if (!auth.refresh) throw Error('Reconnect Zendesk in account settings.')
  return exchange(auth.host, auth.client, { grant_type: 'refresh_token', refresh_token: auth.refresh })
}
export async function authorizeZendesk(input: string, open: (url: string) => Promise<void>) {
  const host = origin(input)
  const client = process.env.ZENDESK_CLIENT_ID?.trim()
  if (!client) throw Error('Configure the Zendesk public client first.')
  return exchange(
    host,
    client,
    await authorizationCode(host + '/oauth/authorizations/new', client, redirect, scope, open),
  )
}
