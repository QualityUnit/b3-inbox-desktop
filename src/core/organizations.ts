import {collectApproval} from '../team/approval'
import type {Trust} from '../team/trust'
import { cloudSync, registration } from '../team/organizationChat'
import type {DeviceKeys} from '../security'
import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { dashboard, desktopAuthorization, opaqueCode } from '../connectors/organizationLogin'
import type { OrganizationAction, OrganizationView } from '../types'

export { cloudSync }
const slug = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,62}$/)
const id = z.string().regex(opaqueCode)
const grantId = z.string().regex(/^[a-f0-9]{64}$/)
const sessionSecret = z.string().regex(/^[a-f0-9]{64}\.[A-Za-z0-9_-]{43}\.[A-Za-z0-9_-]{43}$/)
const field = z
  .string()
  .min(1)
  .max(512)
  .refine((v) => v === v.trim() && !/[\x00-\x1f\x7f]/.test(v))
const name = field.refine((v) => v.length <= 60)
const role = field.refine((v) => v.length <= 32)
const invitation = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,62}\.[A-Za-z0-9_-]{43}$/)
const expiry = z.number().int().positive()
const catalog = z.object({
  workspace: slug.or(z.literal('')),
  email: z.string().email().max(254),
  expires: expiry,
  deviceId: id,
  canCreate: z.boolean().optional(),
  phonePasskeyRequired: z.boolean().optional(),
  permissions: z
    .object({
      roles: z.array(role).max(500),
      desktop: z.boolean(),
      directory: z.boolean(),
      reports: z.boolean(),
    })
    .optional(),
  organizations: z
    .array(z.object({ workspace: slug, name: field, role: z.enum(['Owner', 'Member']) }))
    .max(500),
  colleagues: z.array(field).max(5000).optional(),
  grants: z
    .array(z.object({ id: grantId, host: field, departments: z.array(field).min(1).max(100), role }))
    .max(500),
  invitations: z.array(z.object({ id: invitation, name, role })).max(500),
  devices: z.array(z.object({ id, name: field, expires: expiry })).max(500),
})
const stored = catalog.extend({ session: sessionSecret, context: z.string().uuid() })
type Session = z.infer<typeof stored>
// Only a non-bearer identity binding survives restart. An old cached session is
// migrated into the same binding and can never be used to unlock the desktop.
const guardSchema = z.strictObject({
  version: z.literal(1),
  subject: grantId,
  workspace: slug.or(z.literal('')),
  memberships: z.array(slug).min(1).max(500),
  context: z.string().uuid(),
})
type ProfileGuard = z.infer<typeof guardSchema>

const issued = z.object({ token: z.string().regex(/^ad_[a-f0-9]{64}\.[\w-]{43}$/), expires: expiry })
const sharing = z.strictObject({ drafts: z.boolean(), knowledge: z.boolean() })
export type Binding = {
  context: string
  grantId: string
  workspace: string
  // Only previously approved links written before selective sync omit this.
  sharing?: z.infer<typeof sharing>
}
type Account = {
  id: string
  host: string
  department: string
  attach: (department: string, binding: Binding) => Promise<void>
}
type Cipher = { encrypt(s: string): string; decrypt(s: string): string }
const actionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.enum(['refresh', 'signIn', 'signOut', 'cancel']) }).strict(),
  z.object({ type: z.literal('switch'), id: slug }).strict(),
  z.object({ type: z.literal('accept'), id: z.string().max(220) }).strict(),
  z.object({ type: z.literal('create'), name }).strict(),
  z.object({ type: z.literal('revoke'), id }).strict(),
  z
    .object({ type: z.literal('connect'), accountId: field, grantId, department: field, sharing })
    .strict(),
  z.object({ type: z.literal('assign'), accountId: field, department: field }).strict(),
])

class Denied extends Error {}
class Expired extends Error {
  constructor() {
    super('This device session ended. Sign in again.')
  }
}
async function request(payload: object): Promise<unknown> {
  const res = await fetch(dashboard + '/api/desktop', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    redirect: 'error',
    credentials: 'omit',
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000),
  }).catch(() => {
    throw Error('Cannot reach b3.inbox. Check your connection.')
  })
  if (res.status === 401) throw new Expired()
  if (res.status === 403) throw new Denied('This account does not have permission for that action.')
  if (res.status === 429) throw Error('Too many requests. Try again in a minute.')
  if (!res.ok)
    throw Error('Could not complete the organization request. Check your access and try again.')
  const data = await res.text()
  if (data.length > 2_000_000) throw Error('Invalid organization response.')
  try {
    return JSON.parse(data)
  } catch {
    throw Error('Invalid organization response.')
  }
}

// Do not return zod details containing credentials to Chromium, even on a malformed response.
function checked<T>(schema: z.ZodType<T>, raw: unknown): T {
  const result = schema.safeParse(raw)
  if (!result.success) throw Error('Invalid organization response.')
  return result.data
}

export class Organizations {
  private session?: Session
  private guard?: ProfileGuard
  private expiryTimer?: NodeJS.Timeout
  onLock?: () => void
  private pending?: AbortController
  private pendingCode?: string
  private running = false
  private nextCheck = 0
  private tokens = new Map<string, Promise<z.infer<typeof issued>>>()
  constructor(
    private db: DatabaseSync,
    private cipher: Cipher,
    private open: (url: string) => Promise<void>,
    private post = request,
  ) {
    db.exec('create table if not exists organizationLogin(id integer primary key,cipher text not null)')
    const row = db.prepare('select cipher from organizationLogin where id=1').get()
    if (row) {
      const raw = JSON.parse(cipher.decrypt(String(row.cipher)))
      if (raw?.version === 1) this.guard = checked(guardSchema, raw)
      else {
        const previous = checked(stored, raw)
        this.pin(previous)
        if (!this.guard) this.db.prepare('delete from organizationLogin where id=1').run()
        this.revoke(previous)
      }
    }
  }
  private pin(s: Session) {
    if (!s.organizations.length) return
    const next = checked(guardSchema, {
      version: 1,
      subject: s.session.split('.')[0],
      workspace: s.workspace,
      memberships: s.organizations.map((o) => o.workspace),
      context: s.context,
    })
    if (JSON.stringify(this.guard) === JSON.stringify(next)) return
    this.db
      .prepare('insert or replace into organizationLogin values(1,?)')
      .run(this.cipher.encrypt(JSON.stringify(next)))
    this.guard = next
  }
  private matches(subject: string, c: z.infer<typeof catalog>) {
    const pinned = this.guard
    if (!pinned) return true
    if (subject !== pinned.subject) return false
    return c.organizations.some((o) =>
      pinned.workspace ? o.workspace === pinned.workspace : pinned.memberships.includes(o.workspace),
    )
  }
  private revoke(s: Pick<Session, 'session' | 'deviceId'>) {
    void this.post({ action: 'revoke', session: s.session, id: s.deviceId }).catch(() => {})
  }
  requiresPhonePasskey() {
    return this.session?.phonePasskeyRequired ?? !!this.guard
  }
  async beginPhone() {
    if (this.privacy().locked) throw new Expired()
    const s = this.session
    if (!s) return
    const reply = checked(
      z.discriminatedUnion('required', [
        z.strictObject({ required: z.literal(false) }),
        z.strictObject({ required: z.literal(true), request: id }),
      ]),
      await this.post({ action: 'phoneStart', session: s.session }),
    )
    if (this.session?.session !== s.session || this.privacy().locked) throw new Expired()
    return reply.required ? reply.request : undefined
  }
  async verifyPhone(request: string, receipt: string) {
    const s = this.session
    if (!s || this.privacy().locked) throw new Expired()
    checked(
      z.strictObject({ verified: z.literal(true) }),
      await this.post({ action: 'phoneVerify', session: s.session, request, receipt }),
    )
    if (this.session?.session !== s.session || this.privacy().locked) throw new Expired()
  }
  privacy() {
    this.expire()
    return { managed: !!this.guard, locked: !!this.guard && !this.session }
  }
  lock() {
    this.cancel()
    const previous = this.session
    if (!this.guard || !previous) return
    this.clear()
    this.revoke(previous)
  }
  get busy() {
    return this.running
  }
  cancel() {
    this.pending?.abort()
  }
  private clear() {
    const notify = !!this.session && !!this.guard
    this.tokens.clear()
    clearTimeout(this.expiryTimer)
    this.session = undefined
    if (notify) this.onLock?.()
  }
  expire() {
    if (this.session && this.session.expires <= Date.now()) this.clear()
  }
  // Detect sign-out from another computer even when the organization panel is closed.
  // The sync service also checks revocation on every request.
  async revalidate() {
    this.expire()
    if (!this.session || this.running || Date.now() < this.nextCheck) return
    this.nextCheck = Date.now() + 300000
    await this.run({ type: 'refresh' })
  }
  private save(raw: unknown, previous?: Session, expected?: string) {
    if (previous && previous !== this.session) throw new Expired()
    const c = checked(catalog, raw)
    const session = previous?.session ?? checked(z.object({ session: sessionSecret }), raw).session
    if (
      session.split('.')[1] !== c.deviceId ||
      !c.devices.some((d) => d.id === c.deviceId && d.expires === c.expires) ||
      (previous && (previous.email !== c.email || previous.expires !== c.expires)) ||
      c.expires <= Date.now() ||
      c.expires > Date.now() + 13 * 3600000 ||
      (expected !== undefined && expected !== c.workspace) ||
      (c.workspace ? !c.organizations.some((o) => o.workspace === c.workspace) : c.grants.length > 0)
    )
      throw Error('Invalid organization session.')
    if (!this.matches(session.split('.')[0], c)) {
      if (previous) {
        this.clear()
        this.revoke(previous)
      }
      throw Error('Sign in with the original Google account and active organization membership.')
    }
    const context =
      this.guard?.workspace === c.workspace
        ? this.guard.context
        : previous?.workspace === c.workspace
          ? previous.context
          : randomUUID()
    const next = { ...c, session, context }
    this.pin(next)
    clearTimeout(this.expiryTimer)
    // Timers can wake early relative to the wall clock. Recheck even on an idle desktop.
    const checkExpiry = () => {
      if (this.session !== next) return
      this.expire()
      if (this.session === next) armExpiry()
    }
    const armExpiry = () => {
      this.expiryTimer = setTimeout(checkExpiry, Math.max(1, next.expires - Date.now())).unref()
    }
    armExpiry()
    if (previous?.context !== context) this.tokens.clear()
    this.nextCheck = Date.now() + 300000
    this.session = next
  }
  view(): OrganizationView {
    this.expire()
    const s = this.session
    if (!s)
      return {
        signedIn: false,
        pendingCode: this.pendingCode,
        organizations: [],
        devices: [],
        invitations: [],
      }
    return {
      signedIn: true,
      canCreate: s.canCreate,
      selected: s.workspace || undefined,
      permissions: s.workspace ? s.permissions : undefined,
      email: s.email,
      expires: s.expires,
      organizations: s.organizations.map((o) => ({
        id: o.workspace,
        name: o.name,
        role: o.role,
        ...(o.workspace === s.workspace &&
        s.permissions?.desktop &&
        s.permissions.directory &&
        s.colleagues
          ? { colleagues: s.colleagues }
          : {}),
        grants: o.workspace === s.workspace ? s.grants : [],
      })),
      invitations: s.invitations,
      devices: s.devices.map((d) => ({ ...d, current: d.id === s.deviceId })),
    }
  }
  authorized(b: Binding, host: string, department: string) {
    const s = this.session
    return (
      !!s &&
      s.expires > Date.now() &&
      s.permissions?.desktop === true &&
      b.context === s.context &&
      b.workspace === s.workspace &&
      s.grants.some((g) => g.id === b.grantId && g.host === host && g.departments.includes(department))
    )
  }
  async approval(workspace:string,base:Trust,scope:string,request:boolean){
    const s=this.session
    const [source,host,department]=JSON.parse(scope)
    if(!s||!workspace||s.workspace!==workspace||s.expires<=Date.now()||!s.permissions?.desktop||!s.grants.some(g=>g.host===host&&g.departments.includes(department)))throw new Expired()
    const trust=base.forDepartment(scope,request)
    if(trust===base){if(request)throw Error('Contact your administrator.');return {state:'idle'}}
    const owner=s.organizations.some(o=>o.workspace===workspace&&o.role==='Owner')
    return collectApproval(trust,workspace,scope,s.session.split('.')[0],owner,async publish=>{
      if(this.session!==s||s.expires<=Date.now())throw new Expired()
      const response=await this.post({action:'sharingApproval',workspace,session:s.session,source,host,department,request,publish,name:trust.keys.device.name,...registration(trust.keys,workspace,s.session,'b3-sharing-v1')})
      if(this.session!==s||base.forDepartment(scope)!==trust)throw new Expired()
      return response
    })
  }
  async chatCredential(workspace:string,keys:DeviceKeys){
    const s=this.session
    if(!s||!workspace||s.workspace!==workspace||s.expires<=Date.now()||!s.permissions?.desktop)throw new Expired()
    const result=checked(z.object({token:z.string().regex(/^ac_[a-f0-9]{64}\.[\w-]{43}$/),expires:expiry}),
      await this.post({action:'chatToken',workspace,session:s.session,...registration(keys,workspace,s.session)}))
    if(this.session!==s||result.expires<=Date.now()||result.expires>s.expires)throw new Expired()
    return result
  }
  async credential(b: Binding, host: string, department: string) {
    if (!this.authorized(b, host, department)) throw new Expired()
    const s = this.session!
    const key = b.context + ':' + b.grantId
    let token = this.tokens.get(key)
    if (token && (await token).expires <= Date.now() + 30000) {
      if (this.tokens.get(key) === token) this.tokens.delete(key)
      token = this.tokens.get(key)
    }
    if (!token) {
      token = this.post({
        action: 'token',
        session: s.session,
        workspace: s.workspace,
        id: b.grantId,
      }).then((raw) => {
        const data = checked(issued, raw)
        if (
          !data.token.startsWith('ad_' + b.grantId + '.') ||
          data.expires <= Date.now() ||
          data.expires > s.expires ||
          data.expires > Date.now() + 3700000
        )
          throw Error('Invalid sharing session.')
        return data
      })
      this.tokens.set(key, token)
    }
    try {
      const data = await token
      if (!this.authorized(b, host, department)) throw new Expired()
      return data.token
    } catch (error) {
      if (this.tokens.get(key) === token) this.tokens.delete(key)
      if (error instanceof Expired && s === this.session) this.clear()
      throw error
    }
  }
  async run(input?: OrganizationAction, account?: () => Account): Promise<OrganizationView> {
    if (input === undefined) return this.view()
    const parsed = actionSchema.safeParse(input)
    if (!parsed.success) throw Error('Check the organization details and try again.')
    const a = parsed.data
    if (a.type === 'cancel') {
      this.cancel()
      this.pendingCode = undefined
      return this.view()
    }
    if (this.running) throw Error('Finish the current organization request first.')
    this.running = true
    try {
      this.expire()
      const s = this.session
      if (a.type === 'signIn') {
        if (s) throw Error('Sign out before using another Google account.')
        const controller = (this.pending = new AbortController())
        const exchange = await desktopAuthorization(this.open, controller.signal, (code) => {
          this.pendingCode = code
        })
        const result = await this.post({ action: 'exchange', ...exchange })
        const session = checked(z.object({ session: sessionSecret }), result).session
        const [subject, deviceId] = session.split('.')
        try {
          const c = checked(catalog, result)
          if (controller.signal.aborted) throw Error('Sign-in cancelled.')
          if (!this.matches(subject, c))
            throw Error('Sign in with the original Google account and active organization membership.')
          const selected = this.guard?.workspace
          if (selected && !c.workspace) {
            const data = checked(
              catalog,
              await this.post({ action: 'list', session, workspace: selected }),
            )
            if (controller.signal.aborted) throw Error('Sign-in cancelled.')
            this.save({ ...data, session }, undefined, selected)
          } else this.save(result)
        } catch (error) {
          this.revoke({ session, deviceId })
          throw error
        }
        return this.view()
      }
      if (!s) {
        if (a.type === 'refresh' || a.type === 'signOut') return this.view()
        throw new Expired()
      }
      const { session, workspace } = s
      const list = async (target: string) =>
        this.save(
          await this.post({ action: 'list', session, workspace: target }),
          s,
          target || undefined,
        )
      if (a.type === 'signOut' || (a.type === 'revoke' && a.id === s.deviceId)) {
        this.clear()
        await this.post({ action: 'revoke', session, id: s.deviceId }).catch((err) => {
          if (!(err instanceof Expired))
            throw Error('Signed out here. Revoke this device from another session when online.')
        })
      } else if (a.type === 'refresh') {
        try {
          await list(workspace)
        } catch (error) {
          if (!workspace || !(error instanceof Denied)) throw error
          // The selected organization may have removed this member.
          await list('')
        }
      } else if (a.type === 'switch') {
        if (!s.organizations.some((o) => o.workspace === a.id))
          throw Error('Select an organization you belong to.')
        await list(a.id)
      } else if (a.type === 'revoke') {
        if (!s.devices.some((d) => d.id === a.id)) throw Error('Choose a listed device.')
        await this.post({ action: 'revoke', session, id: a.id })
        await list(workspace)
      } else if (a.type === 'accept') {
        const value = a.id.replace(/^https:\/\/dashboard\.b3inbox\.com\/invite#/, '')
        if (!invitation.safeParse(value).success)
          throw Error('Use the b3.inbox invitation link from your email.')
        this.save(await this.post({ action: 'accept', session, id: value }), s, value.split('.')[0])
      } else if (a.type === 'create') {
        this.save(await this.post({ action: 'create', session, name: a.name }), s)
      } else if (a.type === 'connect' || a.type === 'assign') {
        const current = account?.()
        if (
          !workspace ||
          !current ||
          current.id !== a.accountId ||
          !current.host ||
          (current.department && current.department !== a.department)
        )
          throw Error('Choose a matching helpdesk account and department.')
        if (a.type === 'assign') {
          if (!s.organizations.some((o) => o.workspace === workspace && o.role === 'Owner'))
            throw Error('Owner access required.')
          this.save(
            await this.post({
              action: 'assign',
              session,
              workspace,
              host: current.host,
              departments: [a.department],
            }),
            s,
            workspace,
          )
        } else {
          const binding = { context: s.context, grantId: a.grantId, workspace, sharing: a.sharing }
          if (!this.authorized(binding, current.host, a.department))
            throw Error('This department has not been assigned to your account.')
          await current.attach(a.department, binding)
        }
      }
      return this.view()
    } catch (error) {
      if (error instanceof Expired) this.clear()
      throw error
    } finally {
      this.running = false
      this.pending = undefined
      this.pendingCode = undefined
    }
  }
}
