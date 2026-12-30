import { cloudSync, type Binding, type Organizations } from '../core/organizations'
import { decodeProtectedHeader } from 'jose'
import { checkAuthor, protectProposal, readProposal, opaque, open, seal } from '../security'
import { type Options, type Trust } from './trust'
import { returnedRecord as record, isSealed, type ChannelOperation as Operation } from './protocol'
import { z } from 'zod'
import type { InboxMode } from '../types'

export class Channel {
  constructor(
    readonly trust: Trust,
    readonly options: Options,
    readonly source: InboxMode,
    readonly url: string,
    readonly host: string,
    readonly department: string,
    readonly login?: { binding: Binding; client: Organizations },
  ) {}
  get policy() {
    const policy = this.trust.authorize(this.options.mode, this.url, this.options.pin)
    if (this.login) {
      const { binding, client } = this.login
      if (
        this.options.mode !== 'cloud' ||
        this.url !== cloudSync ||
        policy.company !== binding.workspace ||
        !policy.members.some(
          (m) => m.device.id === this.trust.keys.device.id && m.departments.includes(this.scope),
        ) ||
        !client.authorized(binding, this.host, this.department)
      )
        throw Error('Sign in and approve this device for the selected organization first.')
    }
    return policy
  }
  get sharing() {
    // Older enrolled devices explicitly enabled the original draft and guide connection.
    const options = this.login?.binding.sharing
    if (options === undefined) return { drafts: this.options.mode !== 'github', knowledge: true }
    return { drafts: options?.drafts === true, knowledge: options?.knowledge === true }
  }
  get scope() {
    return JSON.stringify([this.source, this.host, this.department])
  }
  async exchange(
    input: Operation,
    transport: (op: Operation) => Promise<unknown>,
    knowledge = false,
    company = false,
  ) {
    if (knowledge ? !this.sharing.knowledge : !this.sharing.drafts)
      throw Error(knowledge ? 'Knowledge sharing is off.' : 'Draft sharing is off.')
    if (input.op === 'approve' && (knowledge || this.options.mode !== 'cloud'))
      throw Error('Approval requires a hosted draft.')
    const policy = this.policy,
      device = this.trust.keys
    const scope = company ? '' : this.scope
    const original = input.op === 'read' ? input.keys : [input.key]
    const addresses = await Promise.all(
      original.map(async (k) => {
        const tag = knowledge ? 'knowledge' : 'ticket'
        const id = JSON.stringify([tag, scope, k.id])
        const mac = (str: string) => opaque(policy, device, scope, str)
        const key = {
          host: this.host,
          department: this.department,
          id: (knowledge ? (company ? 'k.c.' : 'k.') : '') + (await mac(id)),
          revision: await mac(JSON.stringify([id, k.revision])),
        }
        return { key, original: k, context: { department: scope, id, revision: k.revision } }
      }),
    )
    const first = addresses[0]
    if (!first) throw Error('Missing ticket reference.')
    let wire: Operation
    if (input.op === 'read') wire = { op: 'read', keys: addresses.map((a) => a.key) }
    else if (input.op === 'save') {
      const reviewer = knowledge
        ? checkAuthor(policy, scope, device.device.id, first.original.id)
        : undefined
      const value = await seal(
        policy,
        device,
        first.context,
        reviewer ? await protectProposal(reviewer, input.body) : input.body,
      )
      wire = {
        op: 'save',
        version: input.version,
        key: first.key,
        body: 'b3.' + policy.epoch + '.' + value,
      }
    } else if (input.op === 'invalidate') wire = { op: input.op, key: first.key }
    else if ('version' in input) wire = { op: input.op, key: first.key, version: input.version }
    else wire = { op: input.op, key: first.key, claim: z.string().uuid().parse(input.claim) }
    if (!isSealed(wire) || this.policy !== policy)
      throw Error('Invalid encrypted request or policy changed.')
    const result = await transport(wire)
    if (this.policy !== policy) throw Error('Security policy changed. Refresh.')
    const replies =
      input.op === 'read'
        ? z.array(record).max(100).parse(result)
        : [record.extend({ claim: z.string().uuid().optional() }).parse(result)]
    const decoded = await Promise.all(
      replies.map(async (r) => {
        const slot = addresses.find((a) => a.key.id === r.id && a.key.revision === r.revision)
        if (!slot) throw Error('Unrequested data received.')
        let body = ''
        if (r.state === 'draft') {
          const prefix = 'b3.' + policy.epoch + '.'
          if (!r.body.startsWith(prefix)) {
            if (!knowledge && /^b3\.\d+\./.test(r.body) && Number(r.body.split('.')[1]) < policy.epoch)
              return {
                ...r,
                id: slot.original.id,
                revision: slot.original.revision,
                body: '',
                state: 'superseded',
              }
            throw Error('This item needs the matching company key version.')
          }
          body = await open(policy, device, slot.context, r.body.slice(prefix.length))
          if (knowledge) {
            const signer = decodeProtectedHeader(r.body.slice(prefix.length)).kid!
            const reviewer = checkAuthor(policy, scope, signer, slot.original.id)
            if (reviewer && wire.op === 'save') {
              if (wire.body !== r.body) throw Error('Unexpected suggestion receipt.')
            } else if (reviewer) {
              if (reviewer.id !== device.device.id)
                throw Error('Only the assigned reviewer can open this suggestion.')
              body = await readProposal(device, body)
            }
          }
          if (!body.trim() || body.length > 50000) throw Error('Invalid shared item.')
        }
        if (r.alternatives) {
          if (this.options.mode !== 'mesh' || knowledge || r.state !== 'draft')
            throw Error('Unexpected alternative versions.')
          const prefix = 'b3.' + policy.epoch + '.'
          r.alternatives = await Promise.all(
            r.alternatives.map(async (alt) => {
              if (
                alt.id !== r.id ||
                alt.revision !== r.revision ||
                alt.state !== 'draft' ||
                !alt.body.startsWith(prefix)
              )
                throw Error('Wrong revision in conflict.')
              const text = await open(policy, device, slot.context, alt.body.slice(prefix.length))
              if (!text.trim() || text.length > 50000) throw Error('Invalid alternative.')
              return { ...alt, body: text }
            }),
          )
        }
        if (this.policy !== policy) throw Error('Policy changed during decryption.')
        return { ...r, id: slot.original.id, revision: slot.original.revision, body }
      }),
    )
    return input.op === 'read' ? decoded : decoded[0]
  }
}
