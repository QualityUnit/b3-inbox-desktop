import { Assembly, hostedRelay, relayText, transmit } from './relay.ts'
import { encode, decode, frame, listing, pair, response, unframe, type Ticket } from './protocol.ts'

type Path = '/calls' | '/passkey' | '/pair' | '/drafts' | '/action'
type Reply = { status: number; data: unknown }
export type Transport = { call: (path: Path, body?: unknown) => Promise<Reply>; close: () => void }
type Options = {
  webSocket: (url: string) => WebSocket
  fetch: typeof fetch
  randomBytes?: (length: number) => Uint8Array
  disconnected?: () => void
}

// Once closed, a transport never retries. A new desktop QR code is required.
export function connect(qr: Ticket, options: Options): Transport {
  // Keep the secret out of the long-lived socket callbacks. Never modify caller data.
  let pairingToken = 'origin' in qr ? qr.token : ''
  let key: Uint8Array | undefined = 'relay' in qr ? decode(qr.key) : undefined
  qr = 'relay' in qr ? { ...qr, key: '' } : { ...qr, token: '' }
  const hosted = 'relay' in qr && qr.relay === hostedRelay
  const fragments = new Assembly()
  let snapshot: { revision: string; items: string; calling?: boolean } | undefined
  let reconnect: ReturnType<typeof setTimeout> | undefined
  let closed = false
  let inFlight = false
  let paired = false
  let bearer = ''
  let socket: WebSocket | undefined
  const random = () => options.randomBytes?.(16) ?? crypto.getRandomValues(new Uint8Array(16))
  let challenge = ''
  let counter = 0
  let ready = false
  let stop: AbortController | undefined
  let waiting: ((result?: Reply) => void) | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  function close() {
    if (closed) return
    closed = true
    clearTimeout(timer)
    clearTimeout(reconnect)
    fragments.clear()
    snapshot = undefined
    pairingToken = ''
    stop?.abort()
    const credential = bearer
    bearer = ''
    challenge = ''
    key?.fill(0)
    key = undefined
    waiting?.()
    waiting = undefined
    try {
      socket?.close()
    } catch {
      /* Already disconnected. */
    }
    socket = undefined
    if ('origin' in qr && credential) {
      const abort = new AbortController()
      const limit = setTimeout(() => abort.abort(), 3000)
      const origin = qr.origin
      void Promise.resolve()
        .then(() =>
          options.fetch(origin + '/disconnect', {
            method: 'POST',
            headers: {
              'X-B3-Native': '1',
              Origin: origin,
              'Content-Type': 'application/json',
              Authorization: 'Bearer ' + credential,
            },
            body: '{}',
            redirect: 'error',
            credentials: 'omit',
            cache: 'no-store',
            signal: abort.signal,
          }),
        )
        .catch(() => {})
        .finally(() => clearTimeout(limit))
    }
  }
  function failed() {
    if (closed) return
    close()
    options.disconnected?.()
  }
  async function direct(origin: string, token: string, path: Path, body?: unknown): Promise<Reply> {
    const url = origin + path
    stop = new AbortController()
    const result = await options.fetch(url, {
      method: path === '/drafts' ? 'GET' : 'POST',
      headers: {
        'X-B3-Native': '1',
        Origin: origin,
        'Content-Type': 'application/json',
        ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}),
      },
      body: path === '/drafts' ? undefined : JSON.stringify(path === '/pair' ? { token } : body),
      redirect: 'error',
      credentials: 'omit',
      cache: 'no-store',
      signal: stop.signal,
    })
    if (closed || result.redirected || result.url !== url) throw Error('Connection changed')
    if (result.status === 401 || result.status === 403 || result.status === 410)
      throw Error('Access ended')
    const data = await result.json()
    if (closed) throw Error('Connection closed')
    if (path === '/pair' && result.status === 202) {
      const session = pair.parse(data)
      bearer = session.token
      return {
        status: 202,
        data: { code: session.code, ...(session.passkey ? { passkey: session.passkey } : {}) },
      }
    }
    return { status: result.status, data }
  }
  function relay(q: Extract<Ticket, { relay: string }>, path: Path, body?: unknown): Promise<Reply> {
    return new Promise((resolve, reject) => {
      waiting = (result) => {
        waiting = undefined
        if (result) resolve(result)
        else reject(Error('Connection ended'))
      }
      function send() {
        if (closed || !socket || !key) throw Error('Connection ended')
        if (path === '/pair') challenge = encode(random())
        const request =
          path === '/pair'
            ? { path, body: { challenge } }
            : path === '/action' || path === '/passkey' || path === '/calls'
              ? { path, body }
              : hosted && snapshot
                ? { path, body: { revision: snapshot.revision } }
                : { path }
        const text = frame(key, 1, ++counter, request, random())
        if (!hosted) return socket.send(text)
        const target = socket
        void transmit(text, counter, random(), (part) => {
          if (closed || target !== socket) return false
          target.send(part)
          return true
        }).catch(failed)
      }
      if (socket) {
        send()
        return
      }
      function open(retry: boolean) {
        const ws = (socket = options.webSocket(q.relay))
        if (hosted) ws.binaryType = 'arraybuffer'
        let opened = false
        ws.onopen = () => {
          if (closed || ws !== socket) return
          opened = true
          try {
            ws.send(JSON.stringify({ role: 'phone', room: q.room }))
          } catch {
            failed()
          }
        }
        // One retry is safe only before the phone has sent its room number.
        // Never replay a registration, an approval or a ticket action.
        ws.onerror = ws.onclose = () => {
          if (closed || ws !== socket) return
          if (opened || !retry) return failed()
          socket = undefined
          try {
            ws.close()
          } catch {}
          reconnect = setTimeout(() => {
            if (closed) return
            try {
              open(false)
            } catch {
              failed()
            }
          }, 350)
        }
        ws.onmessage = (e) => {
          if (closed || ws !== socket) return
          try {
            if (!opened || !waiting || !key) throw Error('Unexpected message')
            const message = hosted ? relayText(e.data) : e.data
            if (!ready) {
              if (message !== 'ready') throw Error('Expected desktop')
              ready = true
              send()
              return
            }
            const text = hosted ? fragments.accept(message, counter) : message
            if (text !== undefined) waiting(response.parse(unframe(key, 2, counter, text)))
          } catch {
            failed()
          }
        }
      }
      open(hosted)
    })
  }
  return {
    close,
    async call(path, body) {
      if (closed || inFlight || paired === (path === '/pair')) throw Error('Invalid request state')
      inFlight = true
      timer = setTimeout(failed, path === '/action' ? 180000 : 15000)
      try {
        const data =
          'origin' in qr
            ? await direct(qr.origin, pairingToken, path, body)
            : await relay(qr, path, body)
        if (closed) throw Error('Connection ended')
        if (path === '/pair') {
          if (
            data.status !== 202 ||
            ('relay' in qr && (data.data as { challenge: string }).challenge !== challenge)
          )
            throw Error('Pair again')
          pairingToken = ''
          paired = true
          challenge = ''
        } else if (
          path === '/drafts'
            ? data.status !== 200 && data.status !== 202
            : data.status !== 200 && data.status !== 409
        ) {
          throw Error('Review ended')
        }
        if (hosted && path === '/drafts' && data.status === 200) {
          const reply = data.data as {
            revision?: unknown
            unchanged?: unknown
            remaining?: unknown
            items?: unknown
          }
          if (typeof reply.revision !== 'string' || !/^[\w-]{43}$/.test(reply.revision))
            throw Error('Invalid revision')
          if (reply.unchanged === true) {
            if (!snapshot || snapshot.revision !== reply.revision || reply.items !== undefined)
              throw Error('Invalid revision')
            return {
              status: 200,
              data: listing.parse({
                items: JSON.parse(snapshot.items),
                calling: snapshot.calling,
                remaining: reply.remaining,
              }),
            }
          }
          const fresh = listing.parse(reply)
          snapshot = {
            revision: reply.revision,
            items: JSON.stringify(fresh.items),
            calling: fresh.calling,
          }
          return { status: 200, data: fresh }
        }
        return data
      } catch {
        failed()
        throw Error('Connection ended')
      } finally {
        clearTimeout(timer)
        inFlight = false
      }
    },
  }
}
