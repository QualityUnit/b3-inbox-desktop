import { createServer } from 'node:https'
import { X509Certificate, randomBytes, randomInt, createHash, timingSafeEqual } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { isIPv4 } from 'node:net'
import { readFile } from 'node:fs/promises'
import { once } from 'node:events'
import { z } from 'zod'
import { privateAddress } from '../peer/address'

import { Native, relayConfig, type Read, type Run, type PhoneGate } from './native'
export interface Mobile {
  pair(): string
  native(relay: boolean): Promise<string>
  currentCode(): ReturnType<Native['currentCode']>
  direct: boolean
  relay?: string
  status(): { pending?: string; connected: boolean; origin: string; mode?: 'native' | 'relay' }
  approve(code: string): void
  revoke(): void
  close(): Promise<void>
}
const file = z.string().refine(isAbsolute)
const config = z.strictObject({
  address: z.string().refine(privateAddress),
  origin: z.string(),
  cert: file,
  key: file,
})
const pairing = 120000,
  session = 900000
const secret = () => randomBytes(32).toString('base64url')
const digest = (token: string) => createHash('sha256').update(token).digest()
const cookie = '__Host-b3mobile'
const tokenFormat = /^[\w-]{43}$/
type Access = {
  account: string
  hash: Buffer
  until: number
  phase: 'link' | 'pending' | 'approved'
  code?: string
}

export async function startMobileFromEnv(
  read: Read,
  run: Run = async () => {
    throw Error()
  },
  gate?: PhoneGate,
): Promise<Mobile | undefined> {
  const path = process.env.B3_MOBILE_CONFIG
  const relay = await relayConfig()
  const native = new Native(read, run, relay, undefined, gate)
  if (!path) {
    if (!relay) return
    let closed = false
    return {
      currentCode: () => native.currentCode(),
      direct: false,
      relay: relay.relay,
      pair() {
        throw Error('Direct mode unavailable')
      },
      native(useRelay) {
        if (!useRelay || closed) throw Error('Unavailable')
        return native.pair()
      },
      status: () => ({ origin: relay.relay, ...(native.status() ?? { connected: false }) }),
      approve: (code) => native.approve(code),
      revoke: native.revoke,
      async close() {
        closed = true
        native.revoke()
      },
    }
  }
  if (!isAbsolute(path)) throw Error('Use an absolute B3_MOBILE_CONFIG path.')
  const c = config.parse(JSON.parse(await readFile(path, 'utf8')))
  const url = new URL(c.origin)
  if (
    url.protocol !== 'https:' ||
    url.origin !== c.origin ||
    url.port === '0' ||
    url.hostname.includes(':') ||
    (isIPv4(url.hostname) && url.hostname !== c.address)
  )
    throw Error('Use a canonical HTTPS origin for this private listener.')
  const [cert, key] = await Promise.all([readFile(c.cert), readFile(c.key)])
  const leaf = new X509Certificate(cert)
  const match = isIPv4(url.hostname)
    ? leaf.checkIP(url.hostname)
    : leaf.checkHost(url.hostname, { subject: 'never' })
  if (!match || Date.parse(leaf.validFrom) > Date.now() || Date.parse(leaf.validTo) <= Date.now())
    throw Error('Use a current TLS certificate covering the mobile origin.')
  let state: Access | undefined
  let expiry: NodeJS.Timeout | undefined
  let closed = false
  const revoke = () => {
    native.revoke()
    clearTimeout(expiry)
    state = undefined
  }
  const set = (access: Access) => {
    revoke()
    state = access
    expiry = setTimeout(revoke, Math.max(0, access.until - Date.now()))
    expiry.unref()
  }
  function snapshot() {
    if (!state) return null
    if (state.until > Date.now()) {
      try {
        const data = read()
        if (data && data.accountId === state?.account) return data
      } catch {
        /* Locked, switched or unavailable. Fail closed. */
      }
    }
    revoke()
    return null
  }
  const server = createServer(
    {
      cert,
      key,
      minVersion: 'TLSv1.3',
      handshakeTimeout: 8000,
      requestTimeout: 10000,
      headersTimeout: 8000,
    },
    async (req, res) => {
      const nonce = secret()
      res.setHeader('Cache-Control', 'private, no-store, max-age=0')
      res.setHeader(
        'Content-Security-Policy',
        `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`,
      )
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
      res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
      res.setHeader('Referrer-Policy', 'no-referrer')
      res.setHeader('Connection', 'close')
      const send = (status: number, data: unknown = {}) => {
        res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify(data))
      }
      try {
        if (
          closed ||
          !privateAddress(req.socket.remoteAddress ?? '') ||
          req.headers.host !== url.host ||
          Object.keys(req.headers).some((h) => h === 'forwarded' || h.startsWith('x-forwarded-')) ||
          (req.headers.origin !== undefined && req.headers.origin !== c.origin)
        )
          return send(403)
        if (req.url === '/' && req.method === 'GET') {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
          res.end(page(nonce))
          return
        }
        if (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')
          return send(403)
        if (req.headers['x-b3-native'] === '1' || req.headers.authorization) {
          if (req.headers.cookie || req.headers['sec-fetch-site'] !== undefined) return send(403)
          const path = req.url
          if (!(
            (path === '/drafts' && req.method === 'GET') ||
            ((path === '/pair' ||
              path === '/passkey' ||
              path === '/calls' ||
              path === '/action' ||
              path === '/disconnect') &&
              req.method === 'POST')
          ))
            return send(404)
          let body
          if (req.method === 'POST') {
            if (
              req.headers.origin !== c.origin ||
              req.headers['content-type']?.split(';')[0] !== 'application/json'
            )
              return send(403)
            let length = 0
            const chunks: Buffer[] = []
            for await (const chunk of req) {
              length += chunk.length
              if (length > (path === '/pair' ? 128 : 320000)) return send(413)
              chunks.push(chunk)
            }
            body = JSON.parse(Buffer.concat(chunks).toString())
          }
          if (path === '/action') req.socket.setTimeout(185000)
          const result = await native.request(
            path,
            body,
            req.headers.authorization?.match(/^Bearer ([\w-]{43})$/)?.[1],
          )
          return send(result.status, result.data)
        }
        if (req.url === '/pair' && req.method === 'POST') {
          if (req.headers.origin !== c.origin || req.headers['content-type'] !== 'application/json')
            return send(403)
          let length = 0
          const chunks: Buffer[] = []
          for await (const chunk of req) {
            length += chunk.length
            if (length > 128) return send(413)
            chunks.push(chunk)
          }
          const input = z
            .strictObject({ token: z.string().regex(tokenFormat) })
            .safeParse(JSON.parse(Buffer.concat(chunks).toString()))
          if (
            !input.success ||
            state?.phase !== 'link' ||
            !timingSafeEqual(state.hash, digest(input.data.token)) ||
            !snapshot()
          )
            return send(401)
          const token = secret()
          const code = String(randomInt(1000000)).padStart(6, '0')
          // Consume the URL capability synchronously. No draft is disclosed while approval is pending.
          set({ ...state, phase: 'pending', hash: digest(token), code })
          res.setHeader(
            'Set-Cookie',
            cookie + '=' + token + '; Path=/; HttpOnly; Secure; SameSite=Strict',
          )
          return send(202, { code })
        }
        if (req.url !== '/drafts' || req.method !== 'GET') return send(404)
        const token = req.headers.cookie
          ?.split(/;\s*/)
          .find((v) => v.startsWith(cookie + '='))
          ?.slice(cookie.length + 1)
        if (
          !state ||
          state.phase === 'link' ||
          !token ||
          !tokenFormat.test(token) ||
          !timingSafeEqual(state.hash, digest(token))
        )
          return send(401)
        const data = snapshot()
        if (!data) return send(401)
        if (state.phase === 'pending') return send(202, { code: state.code })
        // Project only display text. A wider service snapshot must never expose local metadata.
        return send(200, {
          remaining: state.until - Date.now(),
          items: data.items.map(({ subject, body }) => ({ subject, body })),
        })
      } catch {
        if (!res.headersSent) send(400)
        else res.destroy()
      }
    },
  )
  server.maxConnections = 24
  server.setTimeout(12000, (socket) => socket.destroy())
  server.listen(Number(url.port || 443), c.address)
  await once(server, 'listening')
  return {
    currentCode: () => native.currentCode(),
    direct: true,
    relay: relay?.relay,
    native(useRelay) {
      revoke()
      if (closed || (useRelay && !relay)) throw Error('Unavailable')
      return native.pair(useRelay ? undefined : c.origin)
    },
    pair() {
      revoke()
      if (closed) throw Error('The mobile listener has stopped.')
      const current = read()
      if (!current?.accountId) throw Error('Open an approved account before pairing.')
      const token = secret()
      set({
        account: current.accountId,
        hash: digest(token),
        phase: 'link',
        until: Date.now() + pairing,
      })
      return c.origin + '/#' + token
    },
    status() {
      const current = native.status()
      if (current) return { origin: current.mode === 'relay' ? relay!.relay : c.origin, ...current }
      snapshot()
      return {
        origin: c.origin,
        connected: state?.phase === 'approved',
        ...(state?.phase === 'pending' ? { pending: state.code } : {}),
      }
    },
    approve(code) {
      if (native.status()) return native.approve(code)
      if (!snapshot() || state?.phase !== 'pending' || !code || state.code !== code)
        throw Error('Check the code on your phone or pair again.')
      set({ account: state.account, hash: state.hash, phase: 'approved', until: Date.now() + session })
    },
    revoke,
    async close() {
      if (closed) return
      closed = true
      revoke()
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
        server.closeAllConnections()
      })
    },
  }
}

function page(nonce: string) {
  return `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>Drafts · b3.inbox</title>
<style nonce="${nonce}">
:root{font:16px/1.55 system-ui,sans-serif;color:#1c3032;background:#f3f7f6;--teal:#08685e;--muted:#607373;--line:#dce7e4}
*{box-sizing:border-box}
body,h1,h2,p{margin:0}
header{background:white;border-bottom:1px solid var(--line);padding-top:env(safe-area-inset-top)}
main,header div{max-width:680px;margin:auto;padding:20px}
header div,section{display:flex;align-items:center;gap:10px}
header div{font-weight:750;font-size:21px;letter-spacing:-.04em}
#bub{width:42px;height:42px;transform:rotate(-8deg)}
#bub[data-state="Prepared replies"]{transform:rotate(0)}
#bub[data-state="Confirm on your desktop"]{transform:rotate(10deg)}
#bub[data-state="View paused"],#bub[data-state="Connection ended"]{transform:translateY(3px) scale(.86)}
#bub[data-state="Desktop unavailable"]{transform:scaleX(-1) rotate(6deg)}
span{margin-left:auto;background:#e2f5ef;color:var(--teal);padding:4px 11px;font-size:13px;border-radius:20px;font-weight:600;letter-spacing:0}
main{padding-top:30px;padding-bottom:calc(40px + env(safe-area-inset-bottom))}
h1{font-size:27px;line-height:1.2;letter-spacing:-.035em}
p{color:var(--muted);font-size:14px;margin:10px 0 20px}
button{margin-left:auto;border:1px solid var(--line);color:var(--teal);background:white;min-height:44px;padding:8px 14px;font:inherit;font-weight:600;border-radius:11px}
details,output{display:block;border:1px solid var(--line);border-radius:16px;background:white;margin:12px 0;box-shadow:0 3px 8px #132f2504;overflow-wrap:anywhere}
summary{padding:18px;font-weight:600;cursor:pointer}
summary::marker{color:var(--teal)}
article{border-top:1px solid var(--line);white-space:pre-wrap;padding:18px;line-height:1.65}
output{font:bold clamp(28px,10vw,40px) ui-monospace,monospace;letter-spacing:.13em;color:var(--teal);text-align:center;padding:24px}
[hidden]{display:none!important}
small{display:block;color:var(--muted);font-size:13px;margin-top:24px}
</style></head>
<body>
<header><div><svg aria-hidden="true" id="bub" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 60">
<path fill="#075451" d="M5 22Q-1-6 13 3L23 10Q32 7 41 10L51 3Q65-6 59 22C73 68-9 68 5 22"/>
<path fill="#fff3dc" d="M32 22C8-1-6 46 21 47Q28 52 32 54Q36 52 43 47C70 46 56-1 32 22"/>
<path fill="#ffad39" d="M26 40Q32 34 38 40L32 48Z"/>
<path fill="none" stroke="#053333" stroke-width="4" stroke-linecap="round" d="M10 15V31a10 10 0 1 0 3-7M30 30h4M36 23C51 13 60 30 47 30C60 30 52 48 36 38"/>
<g fill="#096a61"><circle cx="22" cy="30" r="5"/><circle cx="41" cy="30" r="5"/></g>
<g fill="white"><circle cx="24" cy="28" r="2"/><circle cx="43" cy="28" r="2"/></g></svg>b3.inbox<span>Read only</span></div></header>
<main><section><h1 id="heading">Connecting…</h1><button id="refresh" hidden>Refresh</button></section>
<p id="status" role="status">Checking your desktop connection.</p>
<output id="code" hidden></output>
<div id="items"></div>
<small>Only your desktop can send or change a reply. Keep this screen private.</small></main>
<script nonce="${nonce}">
'use strict'
const get=id=>document.getElementById(id)
const heading=get('heading'),statusLine=get('status'),code=get('code'),items=get('items'),refresh=get('refresh')
let next,cutoff,sequence=0
function clear(){
 sequence++
 clearTimeout(next)
 clearTimeout(cutoff)
 items.replaceChildren()
 code.hidden=true
 code.textContent=''
 refresh.hidden=true
}
function message(title,note){
 clear()
 get('bub').dataset.state=title
 heading.textContent=title
 statusLine.textContent=note
}
function expired(){
 message('Connection ended','Create a new pairing link in the desktop app to view drafts.')
}
async function load(token){
 const current=++sequence
 clearTimeout(next)
 refresh.disabled=true
 try{
  const result=await fetch(token?'/pair':'/drafts',{
    ...(token?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token})}:{}),
    cache:'no-store',credentials:'same-origin',redirect:'error',signal:AbortSignal.timeout(10000)
  })
  const data=await result.json()
  if(current!==sequence)return
  if(result.status===401||result.status===403)return expired()
  if(!result.ok)throw Error()
  if(result.status===202){
    message('Confirm on your desktop','Compare this code with the desktop pairing request. Approve only if both match.')
    code.hidden=false
    code.textContent=data.code
    next=setTimeout(()=>load(),2500)
  }else{
    const previous=[...items.children].map(el=>el.open?el.textContent:null)
    message('Prepared replies',data.items.length?data.items.length+' ready · '+Math.ceil(data.remaining/60000)+' min left':'No selected drafts available.')
    refresh.hidden=false
    for(const [index,item] of data.items.entries()){
      const detail=document.createElement('details'),subject=document.createElement('summary'),body=document.createElement('article')
      subject.textContent=item.subject||'Untitled'
      body.textContent=item.body
      detail.append(subject,body)
      detail.open=previous[index]===detail.textContent
      items.append(detail)
    }
    cutoff=setTimeout(expired,Math.max(0,data.remaining))
    next=setTimeout(()=>load(),15000)
  }
 }catch{
  if(current!==sequence)return
  message('Desktop unavailable','Check your private network and keep the desktop app open. If pairing fails, request a new link.')
  refresh.hidden=false
 }finally{refresh.disabled=false}
}
refresh.onclick=()=>load()
function hide(){message('View paused','Return to this page to reconnect.')}
document.addEventListener('visibilitychange',()=>document.hidden?hide():load())
window.addEventListener('pagehide',hide)
window.addEventListener('pageshow',e=>{if(e.persisted)load()})
function start(){
 clear()
 const token=location.hash.slice(1)
 history.replaceState(null,'','/')
 if(token&&!/^[a-zA-Z0-9_-]{43}$/.test(token))return expired()
 load(token)
}
window.addEventListener('hashchange',start)
start()
</script></body></html>`
}
