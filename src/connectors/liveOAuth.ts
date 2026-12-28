import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { z } from 'zod'
import { origin } from './live'

export interface Grant {
  host: string
  client: string
  access: string
  refresh?: string
  expires: number
}
async function request(url: string, body?: URLSearchParams | object) {
  const form = body instanceof URLSearchParams
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: {
      Accept: 'application/json',
      ...(body
        ? { 'Content-Type': form ? 'application/x-www-form-urlencoded' : 'application/json' }
        : {}),
    },
    body: form ? body : body ? JSON.stringify(body) : undefined,
    redirect: 'error',
    signal: AbortSignal.timeout(20000),
  })
  if (!response.ok)
    throw Error(
      'LiveAgent OAuth ' +
        new URL(url).pathname +
        ' returned HTTP ' +
        response.status +
        '. Reconnect or check your LiveAgent settings.',
    )
  return response.json()
}
async function discover(host: string) {
  const resource = host + '/api/mcp'
  const info = await request(host + '/.well-known/oauth-protected-resource')
  if (
    info.resource !== resource ||
    !Array.isArray(info.authorization_servers) ||
    !info.authorization_servers.includes(host)
  )
    throw Error('Expected LiveAgent MCP discovery on this HTTPS host.')
  const auth = await request(host + '/.well-known/oauth-authorization-server')
  if (auth.issuer !== host || !auth.code_challenge_methods_supported?.includes('S256'))
    throw Error('Invalid LiveAgent OAuth issuer or missing PKCE support.')
  function endpoint(value: string) {
    const url = new URL(value)
    if (url.origin !== host || url.username || url.password || url.hash || url.search)
      throw Error('Refusing cross-origin OAuth endpoint.')
    return url.href
  }
  return {
    resource,
    register: endpoint(auth.registration_endpoint),
    authorize: endpoint(auth.authorization_endpoint),
    token: endpoint(auth.token_endpoint),
  }
}
async function exchange(
  host: string,
  client: string,
  endpoint: string,
  params: Record<string, string>,
  old?: string,
): Promise<Grant> {
  const data = await request(
    endpoint,
    new URLSearchParams({ client_id: client, resource: host + '/api/mcp', ...params }),
  )
  const parsed = z
    .object({
      access_token: z.string().min(1),
      refresh_token: z.string().min(1).optional(),
      expires_in: z.coerce.number().positive().optional(),
      token_type: z.string().regex(/^bearer$/i),
    })
    .safeParse(data)
  if (!parsed.success) throw Error('Invalid LiveAgent token response.')
  return {
    host,
    client,
    access: parsed.data.access_token,
    refresh: parsed.data.refresh_token ?? old,
    expires: Date.now() + 1000 * (parsed.data.expires_in ?? 3600),
  }
}
export async function renew(grant: Grant) {
  if (grant.expires > Date.now() + 60000) return grant
  if (!grant.refresh) throw Error('Reconnect LiveAgent in account settings.')
  const { token } = await discover(origin(grant.host))
  return exchange(
    grant.host,
    grant.client,
    token,
    { grant_type: 'refresh_token', refresh_token: grant.refresh },
    grant.refresh,
  )
}
export async function authorizeLiveAgent(url: string, open: (url: string) => Promise<void>) {
  const host = origin(url)
  const endpoints = await discover(host)
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('OAuth callback unavailable')
    const callback = 'http://127.0.0.1:' + address.port + '/callback'
    const options = {
      client_name: 'b3.inbox',
      redirect_uris: [callback],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: 'mcp:tools',
    }
    const registration = await request(endpoints.register, options)
    const client = z.string().min(1).parse(registration.client_id)
    const verifier = randomBytes(48).toString('base64url'),
      state = randomBytes(32).toString('base64url')
    const auth = new URL(endpoints.authorize)
    auth.search = new URLSearchParams({
      response_type: 'code',
      client_id: client,
      redirect_uri: callback,
      scope: 'mcp:tools',
      resource: endpoints.resource,
      state,
      code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    }).toString()
    const code = await new Promise<string>((resolve, reject) => {
      timer = setTimeout(() => reject(Error('LiveAgent sign-in timed out. Connect again.')), 300000)
      server.on('request', (req, res) => {
        res.setHeader('Cache-Control', 'no-store')
        res.setHeader('Referrer-Policy', 'no-referrer')
        res.setHeader('Content-Type', 'text/plain; charset=utf-8')
        if (
          req.method !== 'GET' ||
          req.headers.host !== new URL(callback).host ||
          !req.url?.startsWith('/callback?')
        )
          return res.writeHead(400).end('Invalid request')
        const q = new URL(req.url, callback).searchParams
        if (q.get('state') !== state || (q.has('iss') && q.get('iss') !== host))
          return res.writeHead(403).end('Invalid session')
        const code = q.get('code')
        if (!code || q.has('error')) {
          res.end('Access declined. Return to b3.inbox.')
          reject(Error('LiveAgent access declined.'))
          return
        }
        res.end('Authorization received. Return to b3.inbox to check the connection.')
        resolve(code)
      })
      open(auth.href).catch(() => reject(Error('Could not open your browser.')))
    })
    return await exchange(host, client, endpoints.token, {
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      redirect_uri: callback,
    })
  } finally {
    clearTimeout(timer)
    server.close()
    server.closeAllConnections()
  }
}
