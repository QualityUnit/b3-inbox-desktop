import { request } from 'node:http'
import { connect } from 'node:tls'
import { isSealed, operation, type Operation } from '../team/protocol'
import { endpoint, fingerprint } from './address'

export async function peerCall(
  url: string,
  pin: string,
  token: string,
  input: Operation,
): Promise<unknown> {
  const parsed = operation.safeParse(input)
  if (!parsed.success || !isSealed(parsed.data)) throw Error('Peer rejected an unsealed request.')
  return peerRequest(url, pin, token, '/v1/drafts', parsed.data)
}

export async function peerRequest(
  url: string,
  pin: string,
  token: string,
  path: '/v1/drafts' | '/v1/packages' | '/v1/chat',
  input: unknown,
) {
  const u = endpoint(url)
  if (!/^[0-9a-f]{64}$/.test(pin) || !/^[!-~]{32,512}$/.test(token))
    throw Error('Invalid peer pin or credential.')
  const body = Buffer.from(JSON.stringify(input))
  return new Promise<unknown>((resolve, reject) => {
    // The operator provisions a leaf certificate fingerprint out of band. Do not send
    // HTTP headers or body until the actual TLS connection passes the pin check.
    const socket = connect({
      host: u.hostname,
      port: Number(u.port || 443),
      minVersion: 'TLSv1.3',
      rejectUnauthorized: false,
    })
    const timer = setTimeout(() => socket.destroy(Error('Peer timed out.')), 8000)
    socket.once('close', () => clearTimeout(timer))
    socket.once('error', () =>
      reject(Error('Peer unreachable. Verify the coordinator before retrying.')),
    )
    socket.once('secureConnect', () => {
      const cert = socket.getPeerX509Certificate()
      if (
        !cert ||
        fingerprint(cert) !== pin ||
        !(Date.parse(cert.validFrom) <= Date.now() && Date.now() < Date.parse(cert.validTo))
      ) {
        socket.destroy()
        return reject(Error('Peer certificate pin or validity check failed.'))
      }
      const req = request(
        {
          host: u.hostname,
          port: u.port || 443,
          path,
          method: 'POST',
          createConnection: () => socket,
          headers: {
            Authorization: 'Bearer ' + token,
            'Content-Type': 'application/json',
            'Content-Length': body.length,
            Connection: 'close',
          },
        },
        async (res) => {
          try {
            const chunks: Buffer[] = []
            let size = 0
            for await (const chunk of res) {
              size += chunk.length
              if (size > 8_000_000) throw new RangeError('Peer response too large.')
              chunks.push(chunk)
            }
            if (res.statusCode === 413) throw new RangeError('Batch too large.')
            if (res.statusCode === 409)
              throw Error('Another agent changed or claimed the draft. Refresh before continuing.')
            if (res.statusCode === 401 || res.statusCode === 403) throw Error('Peer access denied.')
            if (res.statusCode !== 200) throw Error('Peer rejected the request.')
            resolve(JSON.parse(Buffer.concat(chunks).toString()))
          } catch (e) {
            reject(e)
          } finally {
            socket.destroy()
          }
        },
      )
      req.once('error', () => {
        socket.destroy()
        reject(Error('Peer request interrupted. Verify the coordinator before retrying.'))
      })
      req.end(body)
    })
    socket.once('close', () => reject(Error('Peer disconnected before completing the request.')))
  })
}
