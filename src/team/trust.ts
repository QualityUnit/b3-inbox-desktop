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
    private security: Security,
    private workspace = '',
    private storage = workspace,
  ) {
    db.exec(
      'create table if not exists trust(id integer primary key,keys text,pin text,epoch integer,signed text)',
    )
    if (workspace)
      db.exec(
        'create table if not exists workspaceTrust(workspace text primary key,keys text,pin text,epoch integer,signed text)',
      )
    const row = workspace
      ? db.prepare('select * from workspaceTrust where workspace=?').get(storage)
      : db.prepare('select * from trust where id=1').get()
    if (row) {
      this.keys = JSON.parse(security.decrypt(String(row.keys)))
      this.pinned = String(row.pin)
      this.epoch = Number(row.epoch)
      this.signed = String(row.signed)
      this.locked = !!this.pinned
    } else {
      this.keys = createDevice(hostname().slice(0, 60) || 'Desktop')
      const wrapped = security.encrypt(JSON.stringify(this.keys))
      if (workspace) db.prepare("insert into workspaceTrust values(?,?,'',0,'')").run(storage, wrapped)
      else db.prepare("insert into trust values(1,?,'',0,'')").run(wrapped)
    }
  }
  private hosted = new Map<string, Trust>()
  hasSigned(value: string) {
    return !!this.active && !this.locked && this.active.validUntil > Date.now() && this.signed === value
  }
  forDepartment(scope: string, create = false): Trust {
    if (
      !this.workspace ||
      this.pinned ||
      this.managed ||
      process.env.B3_COMPANY_KEY ||
      this.workspace !== this.storage
    )
      return this
    if (!this.hosted.has(scope) && create)
      this.hosted.set(
        scope,
        new Trust(this.db, this.security, this.workspace, 'dept:' + this.workspace + ':' + scope),
      )
    return this.hosted.get(scope) ?? this
  }
  departments() {
    return [...this.hosted.keys()]
  }
  async reload() {
    if (
      this.workspace &&
      this.workspace === this.storage &&
      !this.pinned &&
      !this.managed &&
      !process.env.B3_COMPANY_KEY
    ) {
      const prefix = 'dept:' + this.workspace + ':'
      for (const row of this.db
        .prepare('select workspace from workspaceTrust where substr(workspace,1,?)=?')
        .all(prefix.length, prefix)) {
        await this.forDepartment(String(row.workspace).slice(prefix.length), true).reload()
      }
    }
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
    if (this.workspace && policy.company !== this.workspace)
      throw Error('This approval is for another organization.')
    const member = policy.members.find((m) => m.device.id === this.keys.device.id)
    if (!this.pinned && !member) throw Error('This device is not enrolled.')
    if (this.signed !== signed) {
      if (this.workspace)
        this.db
          .prepare('update workspaceTrust set pin=?,epoch=?,signed=? where workspace=?')
          .run(pin, policy.epoch, signed, this.storage)
      else
        this.db
          .prepare('update trust set pin=?,epoch=?,signed=? where id=1')
          .run(pin, policy.epoch, signed)
    }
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
      hostedScopes:
        this.pinned || this.managed
          ? []
          : [...this.hosted]
              .filter(([, t]) => !!t.active && !t.locked && t.active.validUntil > Date.now())
              .map(([k]) => k),
      locked: this.locked || (!!p && p.validUntil <= Date.now()),
      pinned: this.pinned || process.env.B3_COMPANY_KEY || '',
      managed: !!this.managed,
      company: p?.company,
      epoch: p?.epoch,
      validUntil: p?.validUntil,
      modes: p?.modes ?? [],
      providers: p?.providers ?? [],
      required: !!p?.requireTeam,
      chatAllowed: p?.allowChat !== false,
      approvedScopes: p?.members.find((m) => m.device.id === this.keys.device.id)?.departments,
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

// Device enrollment is local to a workspace. Keep existing enterprise-managed
// installations pinned, including when a policy is expired or cannot be read.
export class WorkspaceTrust {
  private loaded = new Map<string, Trust>()
  constructor(
    private db: DatabaseSync,
    private security: Security,
    private base: Trust,
  ) {}
  async prepare(id: string) {
    if (!id || this.loaded.has(id)) return
    const status = this.base.status()
    if (
      status.managed ||
      process.env.B3_COMPANY_KEY ||
      status.company === id ||
      (status.pinned && !status.company)
    ) {
      this.loaded.set(id, this.base)
      return
    }
    const trust = new Trust(this.db, this.security, id)
    await trust.reload()
    this.loaded.set(id, trust)
  }
  get(id: string) {
    if (!id) return this.base
    const trust = this.loaded.get(id)
    if (!trust) throw Error('Sign in before loading organization keys.')
    return trust
  }
}
