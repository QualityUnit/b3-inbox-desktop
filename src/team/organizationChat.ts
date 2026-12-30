import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto'
import { CompactSign, compactVerify, decodeProtectedHeader, GeneralEncrypt } from 'jose'
import { z } from 'zod'
import { paidEvent } from './paidEvent'
import type { Organizations } from '../core/organizations'
export const cloudSync = 'https://sync.b3inbox.com'
import { decryptRoom, type DeviceKeys } from '../security'
import type { Trust } from './trust'

const b64 = (value: string) => Buffer.from(value, 'base64url')
const key = (value: string) => createPublicKey({ type: 'spki', format: 'der', key: b64(value) })
const secret = (keys: DeviceKeys) =>
  createPrivateKey({ type: 'pkcs8', format: 'der', key: b64(keys.signingSecret) })
const encoded = z.string().regex(/^[\w-]{59}$/)
const directory = z.object({
  workspace: z.string().optional(),
  groupCallsUntil: z.number().int().nonnegative().optional(),
  devices: z
    .array(
      z.object({
        id: z.string().regex(/^[\w-]{43}$/),
        name: z.string().min(1).max(254),
        signingKey: encoded,
        encryptionKey: encoded,
      }),
    )
    .min(1)
    .max(256),
})
type Device = z.infer<typeof directory>['devices'][number]
export function registration(
  keys: DeviceKeys,
  workspace: string,
  session: string,
  purpose = 'b3-chat-register-v1',
) {
  const { signingKey, encryptionKey } = keys.device
  const hash = createHash('sha256').update(session).digest('hex')
  return {
    keys: { signingKey, encryptionKey },
    proof: sign(
      null,
      Buffer.from(JSON.stringify([purpose, workspace, hash, signingKey, encryptionKey])),
      secret(keys),
    ).toString('base64url'),
  }
}

export class OrganizationChannel {
  readonly url = cloudSync
  readonly scope: string
  readonly login = undefined
  readonly policy
  constructor(
    readonly trust: Trust,
    company: string,
    devices: Device[],
    validUntil: number,
  ) {
    this.scope = JSON.stringify(['organization-chat', company])
    if (
      !devices.some((d) => d.id === trust.keys.device.id) ||
      new Set(devices.map((d) => d.id)).size !== devices.length
    )
      throw Error('Device unavailable.')
    for (const d of devices) {
      const fingerprint = createHash('sha256')
        .update(JSON.stringify([d.signingKey, d.encryptionKey]))
        .digest('base64url')
      if (
        d.id !== fingerprint ||
        key(d.signingKey).asymmetricKeyType !== 'ed25519' ||
        key(d.encryptionKey).asymmetricKeyType !== 'x25519'
      )
        throw Error('Invalid chat device.')
    }
    this.policy = {
      company,
      epoch: 1,
      validUntil,
      allowChat: true,
      allowExport: false,
      allowRemoteControl: false,
      allowCalls: true,
      allowRelay: false,
      chatRetentionDays: 30,
      chatChannels: [] as { room: string; scope: string; members: string[] }[],
      members: devices.map((device) => ({ device, departments: [this.scope] })),
    }
  }
  async encrypt(id: string, kind: string, recipients: string[], text: string) {
    const members = this.policy.members.filter(
      (m) => !recipients.length || recipients.includes(m.device.id),
    )
    if (recipients.length && members.length !== recipients.length)
      throw Error('Chat membership changed.')
    const body = Buffer.from(JSON.stringify([this.scope, id, kind, text]))
    const encrypted = new GeneralEncrypt(body).setProtectedHeader({ enc: 'A256GCM', typ: 'b3-chat-v1' })
    for (const { device } of members)
      encrypted
        .addRecipient(key(device.encryptionKey))
        .setUnprotectedHeader({ alg: 'ECDH-ES+A256KW', kid: device.id })
    const jwe = await encrypted.encrypt()
    // Bind the billing flag without exposing the roster or contents to the relay.
    const group = paidEvent(JSON.parse(text))
    return (
      'b3.1.' +
      (await new CompactSign(Buffer.from(JSON.stringify(jwe)))
        .setProtectedHeader({
          alg: 'EdDSA',
          typ: 'b3-chat-v1',
          ...(group ? { group: true } : {}),
          kid: this.trust.keys.device.id,
        })
        .sign(secret(this.trust.keys)))
    )
  }
  async decrypt(id: string, kind: string, cipher: string) {
    if (!cipher.startsWith('b3.1.')) return
    const signed = cipher.slice(5)
    const head = decodeProtectedHeader(signed)
    const sender = this.policy.members.find((m) => m.device.id === head.kid)
    if (!sender || head.typ !== 'b3-chat-v1') return
    const verified = await compactVerify(signed, key(sender.device.signingKey), {
      algorithms: ['EdDSA'],
    })
    const plain = await decryptRoom(
      this.trust.keys,
      JSON.parse(Buffer.from(verified.payload).toString()),
      'b3-chat-v1',
    )
    if (!plain) return
    const [scope, event, type, text] = JSON.parse(plain)
    if (scope !== this.scope || id !== event || kind !== type) throw Error('Unexpected chat event.')
    if (paidEvent(JSON.parse(text)) !== (head.group === true)) throw Error('Invalid meeting envelope.')
    return { text, from: sender.device.id }
  }
}

export class OrganizationChat {
  readonly url = cloudSync
  readonly mode = 'cloud'
  readonly department = 'general'
  channel?: OrganizationChannel
  private refreshed = 0
  private groupCallsUntil = 0
  private updating?: Promise<void>
  get groupCalls(): boolean {
    const now = Date.now()
    return !!(
      this.valid() &&
      this.credential &&
      this.channel &&
      now >= this.refreshed &&
      now - this.refreshed < 30000 &&
      this.credential.expires > now &&
      this.groupCallsUntil > now
    )
  }
  private credential?: { token: string; expires: number }
  private current = ''
  constructor(
    private client: Organizations,
    private workspace: string,
    private trust: Trust,
  ) {}
  private valid() {
    const view = this.client.view()
    return (
      view.signedIn &&
      view.selected === this.workspace &&
      view.permissions?.desktop &&
      !this.trust.status().pinned &&
      !this.trust.status().managed &&
      !this.trust.status().locked
    )
  }
  async refresh(force: boolean) {
    if (!this.valid()) throw Error('Organization access changed.')
    if (
      !force &&
      this.refreshed <= Date.now() &&
      this.refreshed > Date.now() - 30000 &&
      this.channel &&
      this.channel.policy.validUntil > Date.now() + 10000
    )
      return
    // A group invite signals multiple peers at once. Share the in-flight
    // directory refresh so concurrent sends cannot invalidate one another.
    this.updating ??= this.loadDirectory()
      .catch((error) => {
        this.groupCallsUntil = 0
        this.refreshed = 0
        throw error
      })
      .finally(() => {
        this.updating = undefined
      })
    return this.updating
  }
  private async loadDirectory() {
    const response = directory.parse(await this.chat({ op: 'directory' }))
    if (!this.valid()) throw Error('Organization access changed.')
    if (response.workspace !== undefined && response.workspace !== this.workspace)
      throw Error('Organization access changed.')
    const peers = response.devices.sort((a, b) => a.id.localeCompare(b.id))
    const stamp = JSON.stringify([peers, this.credential!.expires])
    if (this.current !== stamp) {
      this.channel = new OrganizationChannel(this.trust, this.workspace, peers, this.credential!.expires)
      this.current = stamp
    }
    this.refreshed = Date.now()
    this.groupCallsUntil = response.workspace === this.workspace ? (response.groupCallsUntil ?? 0) : 0
  }
  async chat(input: object) {
    if (!this.valid()) throw Error('Organization access changed.')
    if (!this.credential || this.credential.expires <= Date.now() + 15000)
      this.credential = await this.client.chatCredential(this.workspace, this.trust.keys)
    if (!this.valid()) throw Error('Organization access changed.')
    if ('group' in input && !this.groupCalls) throw Error('Group calls require a paid workspace.')
    const response = await fetch(this.url + '/v1/chat', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
      headers: { Authorization: 'Bearer ' + this.credential.token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...input, host: 'b3:organization-chat', department: this.department }),
    })
    if (!response.ok || !this.valid()) {
      this.credential = undefined
      this.refreshed = 0
      throw Error('Team chat is unavailable. Try again shortly.')
    }
    return response.json()
  }
}
