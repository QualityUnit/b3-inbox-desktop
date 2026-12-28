import { createHash, randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'

export async function authorizationCode(
  endpoint: string,
  client: string,
  redirect: string,
  scope: string,
  open: (url: string) => Promise<void>,
) {
  const verifier = randomBytes(48).toString('base64url'),
    state = randomBytes(32).toString('base64url')
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: client,
    redirect_uri: redirect,
    scope,
    state,
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  })
  if (new URL(endpoint).hostname === 'login.microsoftonline.com') params.set('prompt', 'select_account')
  const server = createServer()
  try {
    server.listen(Number(new URL(redirect).port), '127.0.0.1')
    await once(server, 'listening')
    const code = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Sign-in timed out.')), 180000)
      server.once('close', () => clearTimeout(timer))
      server.on('request', (req, res) => {
        const url = new URL(redirect)
        url.search = (req.url ?? '').split('?')[1] ?? ''
        if (
          req.method !== 'GET' ||
          req.headers.host !== url.host ||
          req.url?.split('?')[0] !== url.pathname ||
          url.searchParams.get('state') !== state
        ) {
          res.writeHead(400, { Connection: 'close' }).end()
          return
        }
        const value = url.searchParams.get('code')
        res
          .writeHead(200, {
            'Content-Type': 'text/plain',
            'Cache-Control': 'no-store',
            Connection: 'close',
          })
          .end('Return to b3.inbox to check your connection.')
        if (!value || url.searchParams.has('error')) reject(Error('Authorization cancelled.'))
        else resolve(value)
      })
      open(endpoint + '?' + params).catch(reject)
    })
    return {
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirect,
      code_verifier: verifier,
      scope,
    }
  } finally {
    server.close()
    server.closeAllConnections()
  }
}
