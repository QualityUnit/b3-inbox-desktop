import { isIPv4 } from 'node:net'
import { createHash, X509Certificate } from 'node:crypto'

// Explicit IPv4 avoids DNS rebinding and prevents discovery traffic.
export function privateAddress(host: string) {
  if (!isIPv4(host)) return false
  const [a, b] = host.split('.').map(Number)
  return (
    a === 10 ||
    a === 127 ||
    (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 100 && b >= 64 && b <= 127)
  )
}

export function endpoint(origin: string) {
  const url = new URL(origin)
  if (
    url.protocol !== 'https:' ||
    !privateAddress(url.hostname) ||
    (origin !== url.origin && origin !== url.origin + '/')
  )
    throw Error('Use an HTTPS origin with the private IPv4 address of your peer.')
  return url
}

export function fingerprint(cert: X509Certificate) {
  return createHash('sha256').update(cert.raw).digest('hex')
}
