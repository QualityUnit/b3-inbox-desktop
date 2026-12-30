import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'

export const dashboard = 'https://dashboard.b3inbox.com'
export const opaqueCode = /^[a-zA-Z0-9_-]{43}$/

// Only the one-use code traverses loopback. The verifier never enters the browser.
export async function desktopAuthorization(
  open: (url: string) => Promise<void>,
  signal: AbortSignal,
  pending: (code: string) => void,
) {
  const state = randomBytes(32).toString('base64url')
  const verifier = randomBytes(32).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const server = createServer({ headersTimeout: 5000, requestTimeout: 8000, maxHeaderSize: 8192 })
  server.maxConnections = 12
  try {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening', { signal })
    signal.throwIfAborted()
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Cannot open Google sign-in.')
    const port = String(address.port)
    const platforms: Record<string, string> = { darwin: 'Mac', win32: 'Windows', linux: 'Linux' }
    const device = 'b3.inbox on ' + (platforms[process.platform] || 'desktop')
    const params = new URLSearchParams({ port, state, challenge, device })
    pending(state.slice(0, 6))
    const code = await new Promise<string>((resolve, reject) => {
      const cancel = () => reject(Error('Sign-in cancelled.'))
      const timer = setTimeout(() => reject(Error('Sign-in timed out. Try again.')), 300000)
      signal.addEventListener('abort', cancel, { once: true })
      server.once('close', () => {
        clearTimeout(timer)
        signal.removeEventListener('abort', cancel)
      })
      server.once('error', () => reject(Error('Sign-in interrupted. Try again.')))
      server.on('request', (req, res) => {
        res.setHeader('Connection', 'close')
        res.setHeader('Cache-Control', 'no-store')
        res.setHeader('Referrer-Policy', 'no-referrer')
        res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'")
        res.setHeader('Content-Type', 'text/plain; charset=utf-8')
        const [path, query, extra] = (req.url || '').split('?')
        const q = new URLSearchParams(query)
        const code = q.get('code') || ''
        if (
          req.method !== 'GET' ||
          req.headers.host !== '127.0.0.1:' + port ||
          path !== '/desktop' ||
          extra !== undefined ||
          q.size !== 2 ||
          q.get('state') !== state ||
          (!opaqueCode.test(code) && q.get('error') !== 'access_denied')
        ) {
          res.writeHead(400).end('Invalid request.')
          return
        }
        res.end('Return to b3.inbox. You can close this tab.')
        if (q.has('error')) cancel()
        else resolve(code)
      })
      open(dashboard + '/desktop#' + params).catch(() =>
        reject(Error('Could not open the sign-in page.')),
      )
    })
    return { code, verifier }
  } finally {
    server.close()
    server.closeAllConnections()
  }
}
