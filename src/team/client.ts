import { meshChat } from '../mesh'
import { peerRequest } from '../peer/client'
import { chatRequest } from './chatTransport'
import { draftRequest } from './request'
import { Channel } from './channel'
import { provider } from '../byos/provider'
import { z } from 'zod'
import { returnedRecord as record, type ChannelOperation as Operation, type Key } from './protocol'
import type { Item } from '../types'
export function teamOrigin(endpoint: string) {
  const u = new URL(endpoint)
  if (
    u.href !== u.origin + '/' ||
    !(u.protocol === 'https:' || (u.protocol === 'http:' && u.hostname === '127.0.0.1'))
  )
    throw Error('Use an HTTPS draft service origin.')
  return u.origin
}
export class Team {
  constructor(
    readonly url: string,
    private token: string,
    readonly host: string,
    readonly department: string,
    readonly channel?: Channel,
  ) {}
  get storage() {
    if (!this.channel) return
    return provider(this.channel.options, this.url, this.token, this.channel.trust.keys.device.id)
  }
  get guidanceStore(): Team {
    const ch = this.channel,
      g = ch?.options.github
    return ch && g
      ? new Team(
          g.url,
          g.token,
          this.host,
          this.department,
          new Channel(ch.trust, { mode: 'github' }, ch.source, g.url, this.host, this.department),
        )
      : this
  }
  get mode() {
    return this.channel?.options.mode
  }
  get draftsEnabled() {
    return this.channel?.sharing.drafts ?? true
  }
  get canClaim() {
    return this.mode !== 'mesh' && this.mode !== 'github'
  }
  matches(t: Pick<Item, 'source' | 'department'>) {
    return (
      t.source !== 'demo' &&
      (!this.channel || t.source === this.channel.source) &&
      t.department === this.department
    )
  }
  scope(t: Pick<Item, 'source' | 'department'>) {
    return this.draftsEnabled && this.matches(t)
  }
  key(t: Item): Key {
    if (!this.scope(t)) throw Error('Wrong draft department.')
    return { host: this.host, department: this.department, id: t.id, revision: t.revision }
  }
  private async call(
    input: Operation,
    knowledge = false,
    company = false,
    beforeWrite?: () => void,
  ): Promise<unknown> {
    // Re-check the authorizing session after any asynchronous sealing and before transport.
    const transport = (op: Operation) => {
      beforeWrite?.()
      return this.transport(op, beforeWrite)
    }
    if (this.channel) return this.channel.exchange(input, transport, knowledge, company)
    if (!this.url.startsWith('http://127.0.0.1:')) throw Error('Reconnect with an enrolled device.')
    return transport(input)
  }
  async vectorPages(prefix: string, count: number) {
    if (!this.channel || this.mode !== 'cloud') throw Error('Encrypted cloud required')
    const revision = String(this.channel.policy.epoch)
    const keys = Array.from({ length: count }, (_, i) => ({
      host: this.host,
      department: this.department,
      id: prefix + i,
      revision,
    }))
    const rows = z.array(record).parse(await this.call({ op: 'read', keys }, true))
    return new Map(rows.map((row) => [Number(row.id.slice(prefix.length)), row.body]))
  }
  async knowledge(name: string, company: boolean, body?: string, guard?: () => void) {
    if (!this.channel) throw Error('Secure connection required.')
    const key = {
      host: this.host,
      department: this.department,
      id: name,
      revision: String(this.channel.policy.epoch),
    }
    if (body !== undefined) {
      await this.call({ op: 'save', key, version: 0, body }, true, company, guard)
      return body
    }
    const value=await this.findKnowledge(name,company)
    if(!value)throw Error('No matching shared guidance in this key version.')
    return value
  }
  async findKnowledge(name:string,company:boolean) {
    if(!this.channel)throw Error('Secure connection required.')
    const key={host:this.host,department:this.department,id:name,revision:String(this.channel.policy.epoch)}
    const rows=z.array(record).parse(await this.call({op:'read',keys:[key]},true,company))
    if(rows.length>1)throw Error('Conflicting guide records.')
    return rows[0]?.body
  }
  private async bearer() {
    const login = this.channel?.login
    return login ? login.client.credential(login.binding, this.host, this.department) : this.token
  }
  private async transport(input: Operation, guard?: () => void) {
    const store = this.storage
    if (input.op === 'approve') {
      if (this.mode !== 'cloud' || store) throw Error('Only hosted drafts can be approved.')
    } else if (store) return store.call(input)
    if (this.channel && !this.url.startsWith('https://')) throw Error('Cloud requires HTTPS.')
    const policy = this.channel?.policy
    const r = await draftRequest(input.op === 'read', async () => {
      const token = this.channel?.login ? await this.bearer() : this.token
      if (this.channel?.login) guard?.()
      if (policy !== this.channel?.policy) throw Error('Sync authorization changed.')
      return fetch(this.url + '/v1/drafts', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
        redirect: 'error',
        // Allow for a slow TLS handshake. Never automatically replay a write.
        signal: AbortSignal.timeout(this.channel?.options.mode === 'cloud' ? 30_000 : 8000),
      })
    })
    if (r.status === 413) throw new RangeError('Batch too large.')
    if (!r.ok)
      throw Error(
        r.status === 409
          ? 'Another agent changed or claimed the draft. Refresh before continuing.'
          : r.status === 401 || r.status === 403
            ? 'Draft service denied access to this account or department.'
            : 'Draft service unavailable.',
      )
    return r.json()
  }
  async chat(input: object): Promise<unknown> {
    const channel = this.channel
    if (!channel) throw Error('Enroll a device first.')
    const policy = channel.policy
    const { mode, pin } = channel.options
    const req = { ...input, host: this.host, department: this.department }
    if (mode === 'mesh') return meshChat(this.url, chatRequest.parse(req))
    if (mode === 'peer' || mode === 'node')
      return peerRequest(this.url, pin ?? '', this.token, '/v1/chat', chatRequest.parse(req))
    if (mode !== 'cloud' || !this.url.startsWith('https://'))
      throw Error('Chat requires a secure team transport.')
    const token = await this.bearer()
    if (policy !== channel.policy) throw Error('Sync authorization changed.')
    const response = await fetch(this.url + '/v1/chat', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
    })
    if (!response.ok || policy !== channel.policy)
      throw Error('Check team chat access and server configuration.')
    return response.json()
  }
  async test() {
    if (this.channel) {
      const p = this.channel.policy
      if (
        !p.members.some(
          (m) =>
            m.device.id === this.channel!.trust.keys.device.id &&
            m.departments.includes(this.channel!.scope),
        )
      )
        throw Error('This device is not approved for that department.')
      if (this.channel.options.github) await this.guidanceStore.test()
      await this.storage?.test?.()
      if (this.channel.policy !== p) throw Error('Security policy changed.')
      if (this.mode === 'github') return
      // A chat-only connection must not request draft or guide records.
      if (!this.draftsEnabled && !this.channel.sharing.knowledge) {
        if (p.allowChat === false) throw Error('Chat disabled by your organization.')
        await this.bearer()
        if (this.channel.policy !== p) throw Error('Security policy changed.')
        return
      }
    }
    await this.call(
      {
        op: 'read',
        keys: [
          { host: this.host, department: this.department, id: 'connection-test', revision: 'check' },
        ],
      },
      !this.draftsEnabled,
    )
  }
  async read(tickets: Item[]): Promise<z.infer<typeof record>[]> {
    try {
      return z
        .array(record)
        .parse(await this.call({ op: 'read', keys: tickets.map((t) => this.key(t)) }))
    } catch (e) {
      if (!(e instanceof RangeError) || tickets.length < 2) throw e
      const middle = Math.floor(tickets.length / 2)
      return [
        ...(await this.read(tickets.slice(0, middle))),
        ...(await this.read(tickets.slice(middle))),
      ]
    }
  }
  async save(t: Item, body: string, beforeWrite?: () => void) {
    const saved = record.parse(
      await this.call(
        { op: 'save', key: this.key(t), body, version: t.team?.version ?? 0 },
        false,
        false,
        beforeWrite,
      ),
    )
    if (this.mode === 'cloud' && (saved.approvedBy || saved.body !== body || saved.state !== 'draft'))
      throw Error('The saved draft needs to be refreshed before review.')
    return saved
  }
  async approve(t: Item, beforeWrite?: () => void) {
    const expected = t.team
    if (
      this.mode !== 'cloud' ||
      !expected?.reviewRequired ||
      !expected.canApprove ||
      expected.approvedBy ||
      !t.draft?.body.trim()
    )
      throw Error('This draft cannot be approved by your account.')
    const policy = this.channel!.policy
    const rows = await this.read([t])
    const current = rows[0]
    if (
      rows.length !== 1 ||
      current.state !== 'draft' ||
      current.version !== expected.version ||
      current.body !== t.draft.body ||
      current.author !== expected.author ||
      !current.reviewRequired ||
      !current.canApprove ||
      current.approvedBy ||
      this.channel!.policy !== policy
    )
      throw Error('Draft or review permissions changed. Refresh and review it again.')
    const result = record.parse(
      await this.call(
        { op: 'approve', key: this.key(t), version: expected.version },
        false,
        false,
        beforeWrite,
      ),
    )
    if (
      result.state !== 'draft' ||
      result.body !== current.body ||
      result.version !== current.version + 1 ||
      result.author !== current.author ||
      !result.approvedBy ||
      !result.reviewRequired ||
      this.channel!.policy !== policy
    )
      throw Error('Approval could not be verified. Refresh before continuing.')
    return result
  }
  async claim(t: Item, beforeWrite?: () => void) {
    if (!this.canClaim) throw Error('Shared sending requires a coordinator or conditional storage.')
    if (!t.team) throw Error('Wait for draft sharing to finish.')
    if (this.channel) {
      const [current] = await this.read([t])
      if (
        this.mode === 'cloud' &&
        ((current?.reviewRequired && !current.approvedBy) ||
          current?.approvedBy !== t.team.approvedBy ||
          current?.reviewRequired !== t.team.reviewRequired)
      )
        throw Error('Check the latest second-person approval before continuing.')
      if (
        current?.state !== 'draft' ||
        current.version !== t.team.version ||
        current.body !== t.draft?.body
      )
        throw Error('Shared draft changed. Refresh and review it again.')
    }
    return record
      .extend({ claim: z.string().uuid() })
      .parse(
        await this.call(
          { op: 'claim', key: this.key(t), version: t.team.version },
          false,
          false,
          beforeWrite,
        ),
      )
  }
  async finish(t: Item, claim: string, op: 'sent' | 'resolved' | 'uncertain') {
    await this.call({ op, key: this.key(t), claim })
  }
  async invalidate(t: Item) {
    await this.call({ op: 'invalidate', key: this.key(t) })
  }
}
