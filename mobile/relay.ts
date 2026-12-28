// Shared by the native companion and the desktop. Only the exact hosted URL
// opts into the API Gateway protocol. A self-hosted relay keeps its wire format.
export const hostedRelay = 'wss://relay.b3inbox.com/mobile'
const fragmentSize = 24 * 1024
const messageSize = 2 * 1024 * 1024
const maxParts = Math.ceil(messageSize / fragmentSize)
export const wireLimit = fragmentSize + 256

export function relayText(raw: unknown) {
  if (typeof raw === 'string' && raw.length <= wireLimit) return raw
  if (raw instanceof ArrayBuffer && raw.byteLength <= wireLimit)
    return new TextDecoder().decode(new Uint8Array(raw))
  throw Error('Invalid relay frame')
}

// Fragment the already encrypted, authenticated base64url message. No key,
// ticket identifier or plaintext is present in the routing envelope.
export async function transmit(
  text: string,
  seq: number,
  random: Uint8Array,
  send: (fragment: string) => boolean,
) {
  if (random.length !== 16 || text.length > messageSize || !/^[\w-]+$/.test(text))
    throw Error('Invalid relay message')
  const id = Array.from(random, (b) => b.toString(16).padStart(2, '0')).join('')
  const total = Math.ceil(text.length / fragmentSize)
  for (let part = 0; part < total; part++) {
    if (part > 0) await new Promise<void>((done) => setTimeout(done, 40))
    const data = text.slice(part * fragmentSize, (part + 1) * fragmentSize)
    if (!send(JSON.stringify({ part, total, id, data, seq }))) throw Error('Relay closed')
  }
}

// A single request may be outstanding. Lambda callbacks can arrive out of
// order. Authenticate only after all of the expected fragments have arrived.
export class Assembly {
  private id = ''
  private chunks: string[] = []
  private received = 0
  accept(raw: string, expected: number): string | undefined {
    if (raw.length > wireLimit) throw Error('Oversized relay frame')
    const value = JSON.parse(raw)
    const { id, seq, part, total, data } = value
    if (
      Object.keys(value).length !== 5 ||
      typeof id !== 'string' ||
      !/^[0-9a-f]{32}$/.test(id) ||
      seq !== expected ||
      !Number.isInteger(seq) ||
      seq < 1 ||
      seq > 900 ||
      !Number.isInteger(total) ||
      total < 1 ||
      total > maxParts ||
      !Number.isInteger(part) ||
      part < 0 ||
      part >= total ||
      typeof data !== 'string' ||
      !/^[\w-]+$/.test(data) ||
      data.length > fragmentSize ||
      part * fragmentSize + data.length > messageSize ||
      (part !== total - 1 && data.length !== fragmentSize)
    )
      throw Error('Invalid relay fragment')
    if (!this.id) {
      this.id = id
      this.chunks = new Array(total)
    }
    if (id !== this.id || total !== this.chunks.length || this.chunks[part] !== undefined)
      throw Error('Unexpected relay fragment')
    this.chunks[part] = data
    if (++this.received !== total) return
    const text = this.chunks.join('')
    this.clear()
    return text
  }
  clear() {
    this.id = ''
    this.chunks = []
    this.received = 0
  }
}
