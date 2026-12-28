import type { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { createDevice, verifyPolicy, type DeviceKeys, type Policy } from '../security'
import type { Settings } from '../types'

export type SyncMode = 'peer' | 'node' | 'cloud' | 's3' | 'github' | 'mesh'
export type Options = { mode: SyncMode; pin?: string; github?: { url: string; token: string } }
type Security = { encrypt(v: string): string; decrypt(v: string): string }
export class Trust {
  readonly keys: DeviceKeys
  private active?: Policy
  private pinned = ''
  private epoch = 0
  private signed = ''
  private locked = false
  private managed = process.env.B3_POLICY_FILE
  constructor(
    private db: DatabaseSync,
    security: Security,
  ) {
    db.exec(
      'create table if not exists trust(id integer primary key,keys text,pin text,epoch integer,signed text)',
    )
    const row = db.prepare('select * from trust where id=1').get()
    if (row) {
      this.keys = JSON.parse(security.decrypt(String(row.keys)))
      this.pinned = String(row.pin)
      this.epoch = Number(row.epoch)
      this.signed = String(row.signed)
      this.locked = !!this.pinned
    } else {
      this.keys = createDevice(hostname().slice(0, 60) || 'Desktop')
      db.prepare("insert into trust values(1,?,'',0,'')").run(
        security.encrypt(JSON.stringify(this.keys)),
      )
    }
  }
  async reload() {
    try {
      const pin = process.env.B3_COMPANY_KEY?.trim() || this.pinned
      const signed = this.managed ? readFileSync(this.managed, 'utf8').trim() : this.signed
      if (this.managed || pin || signed) {
        if (!this.locked && signed === this.signed && this.pinned === pin && this.active) return
        await this.install(pin, signed, true)
      }
    } catch {
      this.locked = true
      this.active = undefined
    }
  }
  async install(pin: string, signed: string, system = false) {
    if (this.managed && !system) throw Error('Policy is managed by your administrator.')
    if (
      !pin ||
      !signed ||
      signed.length > 4000000 ||
      (this.pinned && this.pinned !== pin) ||
      (process.env.B3_COMPANY_KEY && pin !== process.env.B3_COMPANY_KEY.trim())
    )
      throw Error('Check the company signing key.')
    const policy = await verifyPolicy(signed, pin, Math.max(1, this.epoch))
    if (
      policy.epoch < this.epoch ||
      (this.epoch === policy.epoch && this.signed !== signed) ||
      (this.pinned && this.pinned !== pin)
    )
      throw Error('A newer or different policy is already installed.')
    const member = policy.members.find((m) => m.device.id === this.keys.device.id)
    if (!this.pinned && !member) throw Error('This device is not enrolled.')
    if (this.signed !== signed)
      this.db
        .prepare('update trust set pin=?,epoch=?,signed=? where id=1')
        .run(pin, policy.epoch, signed)
    this.pinned = pin
    this.epoch = policy.epoch
    this.signed = signed
    this.active = policy
    this.locked = !member
  }
  policy() {
    if (this.locked || (this.active && this.active.validUntil <= Date.now()))
      throw Error('Device approval expired or revoked. Contact your administrator.')
    return this.active
  }
  status() {
    const p = this.active
    return {
      device: this.keys.device,
      locked: this.locked || (!!p && p.validUntil <= Date.now()),
      pinned: this.pinned || process.env.B3_COMPANY_KEY || '',
      managed: !!this.managed,
      company: p?.company,
      epoch: p?.epoch,
      validUntil: p?.validUntil,
      modes: p?.modes ?? [],
      providers: p?.providers ?? [],
      required: !!p?.requireTeam,
      endpoints: p?.endpoints ?? [],
    }
  }
  authorize(mode: SyncMode, url: string, pin?: string) {
    const p = this.policy()
    if (!p || !p.modes.includes(mode))
      throw Error('Enroll this device and choose an approved sync mode.')
    const endpoints = p.endpoints ?? []
    if (
      (p.requireTeam || endpoints.length || ['s3', 'github', 'mesh'].includes(mode)) &&
      !endpoints.some((x) => x.mode === mode && x.url === url && (x.pin ?? '') === (pin ?? ''))
    )
      throw Error('This coordinator is not approved by your company.')
    if (
      p.requireTeam &&
      !['mesh', 'github'].includes(mode) &&
      endpoints.filter((e) => !['github', 'mesh'].includes(e.mode)).length !== 1
    )
      throw Error('Managed sending needs a single designated coordinator.')
    return p
  }
  checkAI(s: Settings) {
    const p = this.policy()
    if (!p) return
    if (s.provider === 'demo' || !p.providers.includes(s.provider))
      throw Error('AI provider blocked by company policy.')
    if (!p.allowSharedFolders && s.sharedDir)
      throw Error('Remove shared folders before drafting under this policy.')
  }
}
