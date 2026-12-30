import { agents } from '../agents/catalog'
import {
  createHash,
  createHmac,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  randomBytes,
  type KeyObject,
} from 'node:crypto'
import {
  GeneralEncrypt,
  generalDecrypt,
  type GeneralJWE,
  CompactEncrypt,
  CompactSign,
  compactDecrypt,
  compactVerify,
  decodeProtectedHeader,
} from 'jose'
import { z } from 'zod'

const field = z.string().min(1).max(512)
const encoded = z
  .string()
  .regex(/^[A-Za-z0-9_-]+$/)
  .max(256)
const key32 = encoded.length(43)
const device = z.strictObject({ id: key32, name: field, signingKey: encoded, encryptionKey: encoded })
const admin = z.strictObject({
  company: field,
  signingKey: encoded,
  signingSecret: encoded,
  encryptionKey: encoded,
  encryptionSecret: encoded,
})
const role = z.enum(['reader', 'contributor', 'publisher'])
const member = z.strictObject({
  device,
  departments: z.array(field),
  access: z
    .strictObject({
      user: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,79}$/),
      company: role,
      departments: z.array(z.strictObject({ scope: field, role })),
    })
    .optional(),
})
const mode = z.enum(['peer', 'node', 'cloud', 'github', 's3', 'mesh'])
const endpoint = z.strictObject({
  mode,
  url: z.string().refine((value) => {
    try {
      const u = new URL(value)
      return (
        u.protocol === 'https:' &&
        (value === u.origin ||
          (u.origin + u.pathname === value &&
            /^\/[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)?$/.test(u.pathname)))
      )
    } catch {
      return false
    }
  }),
  pin: field.optional(),
})
const settings = z.strictObject({
  modes: z.array(mode).max(6),
  providers: z.array(z.enum(agents)).max(agents.length),
  endpoints: z.array(endpoint).optional(),
  requireTeam: z.boolean().default(false),
  allowChat: z.boolean().optional(),
  chatChannels: z
    .array(
      z.strictObject({
        scope: field,
        room: z
          .string()
          .regex(/^[a-z0-9][a-z0-9._-]{0,59}$/)
          .refine((name) => !['direct', 'general'].includes(name) && !name.startsWith('ticket-')),
        members: z.array(key32).min(1).max(64),
      }),
    )
    .max(250)
    .optional(),
  allowRemoteControl: z.boolean().optional(),
  allowCalls: z.boolean().optional(),
  allowRelay: z.boolean().optional(),
  chatRetentionDays: z.number().int().min(1).max(90).optional(),
  allowMobile: z.boolean().optional(),
  allowMobileActions: z
    .array(z.enum(['chat', 'edit', 'approve', 'send']))
    .max(4)
    .optional(),
  mobileRelay: z.string().max(512).optional(),
  allowExport: z.boolean().default(false),
  allowSharedFolders: z.boolean().default(false),
  validUntil: z.number().int().positive(),
})
const config = settings.extend({ members: z.array(member) })
const policy = config.extend({
  company: field,
  epoch: z.number().int().positive(),
  grants: z.array(z.strictObject({ deviceId: key32, wrapped: z.string().min(1) })),
  recovery: z.string().min(1),
})
const bundle = z.strictObject({
  company: field,
  epoch: z.number().int().positive(),
  recipient: field,
  scopes: z.array(z.strictObject({ department: z.string().max(512), content: key32, index: key32 })),
})
const context = z.strictObject({
  department: z.string().max(512),
  id: z.string().min(1).max(4096),
  revision: field,
})
export type Device = z.infer<typeof device>
export type DeviceKeys = { device: Device; signingSecret: string; encryptionSecret: string }
export type Admin = z.infer<typeof admin>
export type Policy = z.infer<typeof policy>
export type PolicyInput = Omit<z.input<typeof config>, 'validUntil'> & { validUntil?: number }
export type Context = z.infer<typeof context>
type Bundle = z.infer<typeof bundle>

const bytes = (s: string) => Buffer.from(s, 'base64url')
const encode = (value: unknown) => Buffer.from(JSON.stringify(value), 'utf8')
const decode = (value: Uint8Array): unknown => JSON.parse(Buffer.from(value).toString('utf8'))
const digest = (value: unknown) => createHash('sha256').update(encode(value)).digest('base64url')
const randomKey = () => randomBytes(32).toString('base64url')
function assert(ok: unknown, reason: string): asserts ok {
  if (!ok) throw Error(reason)
}
function publicKey(data: string, type: 'ed25519' | 'x25519') {
  const key = createPublicKey({ type: 'spki', format: 'der', key: bytes(data) })
  assert(key.asymmetricKeyType === type && spki(key) === data, 'Invalid public key.')
  return key
}
const spki = (key: KeyObject) => key.export({ type: 'spki', format: 'der' }).toString('base64url')
function secret(data: string, pub: string) {
  const key = createPrivateKey({ type: 'pkcs8', format: 'der', key: bytes(data) })
  assert(spki(createPublicKey(key)) === pub, 'Private key mismatch.')
  return key
}
function pair() {
  const sign = generateKeyPairSync('ed25519')
  const box = generateKeyPairSync('x25519')
  return {
    signingKey: spki(sign.publicKey),
    encryptionKey: spki(box.publicKey),
    signingSecret: sign.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64url'),
    encryptionSecret: box.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64url'),
  }
}
export function createDevice(name: string): DeviceKeys {
  const { signingKey, encryptionKey, signingSecret, encryptionSecret } = pair()
  return {
    device: device.parse({ name, id: digest([signingKey, encryptionKey]), signingKey, encryptionKey }),
    signingSecret,
    encryptionSecret,
  }
}
export function createAdmin(company: string): Admin {
  return admin.parse({ company, ...pair() })
}
function validateAdmin(value: Admin) {
  admin.parse(value)
  publicKey(value.signingKey, 'ed25519')
  publicKey(value.encryptionKey, 'x25519')
  secret(value.signingSecret, value.signingKey)
  secret(value.encryptionSecret, value.encryptionKey)
}
function validate(input: z.infer<typeof config>) {
  const unique = (list: string[]) => new Set(list).size === list.length
  assert(unique(input.modes) && unique(input.providers), 'Duplicate policy permissions.')
  const endpoints = input.endpoints ?? []
  assert(
    endpoints.every(
      (e) =>
        input.modes.includes(e.mode) &&
        (['github', 's3'].includes(e.mode) || new URL(e.url).origin === e.url),
    ) && unique(endpoints.map((e) => e.url)),
    'Invalid endpoint grants.',
  )
  const rooms = input.chatChannels ?? []
  assert(unique(rooms.map((r) => JSON.stringify([r.scope, r.room]))), 'Duplicate channel.')
  for (const room of rooms) {
    assert(
      unique(room.members) &&
        room.members.every((id) =>
          input.members.some((m) => m.device.id === id && m.departments.includes(room.scope)),
        ),
      'Invalid channel membership.',
    )
  }
  const ids = new Set<string>()
  const users = new Map<string, string>()
  for (const { device: d, departments, access } of input.members) {
    if (access) {
      assert(
        unique(access.departments.map((x) => x.scope)) &&
          access.departments.every((x) => departments.includes(x.scope)),
        'Invalid knowledge department.',
      )
      const grants = JSON.stringify([
        access.company,
        access.departments.map((x) => [x.scope, x.role]).sort(),
      ])
      assert(
        !users.has(access.user) || users.get(access.user) === grants,
        'Assign one permission set per user.',
      )
      users.set(access.user, grants)
    }
    publicKey(d.signingKey, 'ed25519')
    publicKey(d.encryptionKey, 'x25519')
    assert(d.id === digest([d.signingKey, d.encryptionKey]), 'Invalid device fingerprint.')
    assert(
      unique(departments) && !ids.has(d.signingKey) && !ids.has(d.encryptionKey),
      'Duplicate device key or department.',
    )
    ids.add(d.signingKey)
    ids.add(d.encryptionKey)
  }
}
function wrap(data: Bundle, recipient: string) {
  return new CompactEncrypt(encode(data))
    .setProtectedHeader({ typ: 'inbox-keys-v1', alg: 'ECDH-ES', enc: 'A256GCM' })
    .encrypt(publicKey(recipient, 'x25519'))
}
async function unwrap(value: string, key: KeyObject, p: Policy, recipient: string) {
  const result = await compactDecrypt(value, key, {
    keyManagementAlgorithms: ['ECDH-ES'],
    contentEncryptionAlgorithms: ['A256GCM'],
  })
  const data = bundle.parse(decode(result.plaintext))
  assert(
    result.protectedHeader.typ === 'inbox-keys-v1' &&
      data.company === p.company &&
      data.epoch === p.epoch &&
      data.recipient === recipient,
    'Invalid device key grant.',
  )
  return data.scopes
}
function freeze<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const entry of Object.values(value)) freeze(entry)
    Object.freeze(value)
  }
  return value
}
const verified = new WeakSet<Policy>()
async function authenticate(signed: string, pin: string) {
  const { payload, protectedHeader } = await compactVerify(signed, publicKey(pin, 'ed25519'), {
    algorithms: ['EdDSA'],
  })
  assert(protectedHeader.typ === 'inbox-policy-v1', 'Invalid policy signature type.')
  const p = policy.parse(decode(payload))
  validate(p)
  assert(
    p.grants.length === p.members.length &&
      p.members.every(({ device }, i) => p.grants[i].deviceId === device.id),
    'Invalid policy grants.',
  )
  return freeze(p)
}
export async function verifyPolicy(signed: string, pinnedKey: string, minEpoch = 1): Promise<Policy> {
  const p = await authenticate(signed, pinnedKey)
  assert(
    Number.isSafeInteger(minEpoch) && minEpoch >= 1 && p.epoch >= minEpoch,
    'Policy rollback rejected.',
  )
  assert(p.validUntil > Date.now(), 'Company policy expired.')
  verified.add(p)
  return p
}

// The signed previous policy must be the current one. Keep its index keys even
// for temporarily empty departments. New content keys are generated every epoch.
export async function issuePolicy(
  owner: Admin,
  input: PolicyInput,
  previousSignedPolicy?: string,
): Promise<string> {
  validateAdmin(owner)
  const options = config.parse({ ...input, validUntil: input.validUntil ?? Date.now() + 30 * 86400000 })
  validate(options)
  assert(options.validUntil > Date.now(), 'Company policy expired.')
  const company = owner.company
  const indices = new Map<string, string>()
  let epoch = 1
  if (previousSignedPolicy !== undefined) {
    const previous = await authenticate(previousSignedPolicy, owner.signingKey)
    assert(previous.company === company, 'Wrong company.')
    const old = await unwrap(
      previous.recovery,
      secret(owner.encryptionSecret, owner.encryptionKey),
      previous,
      'admin',
    )
    for (const entry of old) indices.set(entry.department, entry.index)
    epoch = previous.epoch + 1
  }
  for (const scope of ['', ...options.members.flatMap((m) => m.departments)]) {
    if (!indices.has(scope)) indices.set(scope, randomKey())
  }
  const scopes = new Map(
    [...indices].map(([department, index]) => [department, { department, index, content: randomKey() }]),
  )
  const recovery = await wrap(
    { company, epoch, recipient: 'admin', scopes: [...scopes.values()] },
    owner.encryptionKey,
  )
  const grants = await Promise.all(
    options.members.map(async ({ device: d, departments }) => ({
      deviceId: d.id,
      wrapped: await wrap(
        {
          company,
          epoch,
          recipient: d.id,
          scopes: ['', ...departments].map((scope) => scopes.get(scope)!),
        },
        d.encryptionKey,
      ),
    })),
  )
  const data = policy.parse({ ...options, company, epoch, grants, recovery })
  return new CompactSign(encode(data))
    .setProtectedHeader({ alg: 'EdDSA', typ: 'inbox-policy-v1' })
    .sign(secret(owner.signingSecret, owner.signingKey))
}

function membership(p: Policy, id: string, department: string) {
  assert(verified.has(p), 'Verify the signed policy before use.')
  assert(p.validUntil > Date.now(), 'Company policy expired.')
  const grant = p.members.find((m) => m.device.id === id)
  assert(
    grant && (!department || grant.departments.includes(department)),
    'Device is not approved for this scope.',
  )
  return grant.device
}
// A single batch can request two indexes per ticket. Unwrap once per
// verified policy and device, and let the cache die with the policy.
const cache = new WeakMap<
  Policy,
  WeakMap<DeviceKeys, { id: string; secret: string; scopes: ReturnType<typeof unwrap> }>
>()
async function keysFor(p: Policy, keys: DeviceKeys, department: string) {
  const d = membership(p, keys.device.id, department)
  let devices = cache.get(p)
  if (!devices) {
    devices = new WeakMap()
    cache.set(p, devices)
  }
  let entry = devices.get(keys)
  if (!entry || entry.id !== d.id || entry.secret !== keys.encryptionSecret) {
    const grant = p.grants.find((g) => g.deviceId === d.id)!
    const scopes = unwrap(grant.wrapped, secret(keys.encryptionSecret, d.encryptionKey), p, d.id)
    entry = { id: d.id, secret: keys.encryptionSecret, scopes }
    devices.set(keys, entry)
  }
  const scope = (await entry.scopes).find((s) => s.department === department)
  assert(scope, 'Scope key unavailable.')
  return { scope, d }
}

export async function opaque(p: Policy, keys: DeviceKeys, department: string, value: string) {
  const { scope } = await keysFor(p, keys, department)
  return createHmac('sha256', bytes(scope.index)).update(value, 'utf8').digest('base64url')
}

function binding(p: Policy, signer: string, c: Context) {
  return digest(['inbox-payload-v1', p.company, p.epoch, signer, c.department, c.id, c.revision])
}
export async function seal(p: Policy, keys: DeviceKeys, c: Context, plaintext: string) {
  const ctx = context.parse(c)
  const { scope, d } = await keysFor(p, keys, ctx.department)
  const encrypted = await new CompactEncrypt(Buffer.from(plaintext, 'utf8'))
    .setProtectedHeader({
      alg: 'dir',
      enc: 'A256GCM',
      typ: 'inbox-payload-v1',
      kid: binding(p, d.id, ctx),
    })
    .encrypt(bytes(scope.content))
  return new CompactSign(Buffer.from(encrypted))
    .setProtectedHeader({ alg: 'EdDSA', typ: 'inbox-signature-v1', kid: d.id })
    .sign(secret(keys.signingSecret, d.signingKey))
}
export async function open(p: Policy, keys: DeviceKeys, c: Context, envelope: string) {
  const ctx = context.parse(c)
  const { kid, typ } = decodeProtectedHeader(envelope)
  assert(kid && typ === 'inbox-signature-v1', 'Invalid envelope.')
  const signer = membership(p, kid, ctx.department)
  const { payload } = await compactVerify(envelope, publicKey(signer.signingKey, 'ed25519'), {
    algorithms: ['EdDSA'],
  })
  const { scope } = await keysFor(p, keys, ctx.department)
  const { protectedHeader, plaintext } = await compactDecrypt(payload, bytes(scope.content), {
    keyManagementAlgorithms: ['dir'],
    contentEncryptionAlgorithms: ['A256GCM'],
  })
  assert(
    protectedHeader.typ === 'inbox-payload-v1' && protectedHeader.kid === binding(p, kid, ctx),
    'Envelope context mismatch.',
  )
  return Buffer.from(plaintext).toString('utf8')
}

// Use a generated high-entropy recovery code, never a user password.
export async function backupAdmin(owner: Admin) {
  validateAdmin(owner)
  const recoveryCode = randomKey()
  const backup = await new CompactEncrypt(encode(owner))
    .setProtectedHeader({ alg: 'dir', enc: 'A256GCM', typ: 'inbox-admin-v1' })
    .encrypt(bytes(recoveryCode))
  return { backup, recoveryCode }
}
export async function recoverAdmin(backup: string, recoveryCode: string): Promise<Admin> {
  const { protectedHeader, plaintext } = await compactDecrypt(backup, bytes(key32.parse(recoveryCode)), {
    keyManagementAlgorithms: ['dir'],
    contentEncryptionAlgorithms: ['A256GCM'],
  })
  assert(protectedHeader.typ === 'inbox-admin-v1', 'Invalid recovery backup.')
  const restored = admin.parse(decode(plaintext))
  validateAdmin(restored)
  return restored
}

// Only for renewing policies on the offline administrator. The returned
// policy cannot be used to encrypt, decrypt or derive identifiers.
export async function readAdminPolicy(owner: Admin, signed: string) {
  validateAdmin(owner)
  const p = await authenticate(signed, owner.signingKey)
  assert(p.company === owner.company, 'Wrong company.')
  return p
}
export function parseSettings(value: unknown) {
  return settings.partial().parse(value)
}

export function accessFor(p: Policy, id: string, scope: string) {
  const member = p.members.find((m) => m.device.id === id && (!scope || m.departments.includes(scope)))
  const a = member?.access
  return {
    user: a?.user,
    role: scope
      ? (a?.departments.find((x) => x.scope === scope)?.role ?? 'reader')
      : (a?.company ?? 'reader'),
  }
}
export function checkAuthor(p: Policy, scope: string, id: string, name: string) {
  membership(p, id, scope)
  const a = accessFor(p, id, scope)
  assert(p.allowExport && a.user, 'Publishing is not permitted.')
  if (!name.startsWith('review/')) {
    assert(a.role === 'publisher', 'Publisher permission required.')
    return
  }
  const [, target, slug, ...extra] = name.split('/')
  assert(a.role === 'contributor' && slug && !extra.length, 'Contributor permission required.')
  const b = accessFor(p, target, scope)
  assert(b.role === 'publisher' && b.user !== a.user, 'Select a different authorized reviewer.')
  return membership(p, target, scope)
}
export async function protectProposal(d: Device, body: string) {
  return new CompactEncrypt(Buffer.from(body))
    .setProtectedHeader({ typ: 'b3-review-v1', alg: 'ECDH-ES', enc: 'A256GCM' })
    .encrypt(publicKey(d.encryptionKey, 'x25519'))
}
export async function readProposal(keys: DeviceKeys, body: string) {
  const result = await compactDecrypt(body, secret(keys.encryptionSecret, keys.device.encryptionKey), {
    keyManagementAlgorithms: ['ECDH-ES'],
    contentEncryptionAlgorithms: ['A256GCM'],
  })
  assert(result.protectedHeader.typ === 'b3-review-v1', 'Invalid suggestion.')
  return Buffer.from(result.plaintext).toString('utf8')
}

// Private chat adds a recipient-specific layer inside the signed department envelope.
export async function encryptRoom(p: Policy, department: string, ids: string[], body: string) {
  const message = new GeneralEncrypt(Buffer.from(body)).setProtectedHeader({
    enc: 'A256GCM',
    typ: 'b3-private-room-v1',
  })
  for (const id of ids) {
    const d = membership(p, id, department)
    message
      .addRecipient(publicKey(d.encryptionKey, 'x25519'))
      .setUnprotectedHeader({ alg: 'ECDH-ES+A256KW', kid: id })
  }
  return message.encrypt()
}
export async function decryptRoom(keys: DeviceKeys, encrypted: GeneralJWE, expected: 'b3-private-room-v1' | 'b3-chat-v1' = 'b3-private-room-v1') {
  const recipients = encrypted.recipients.filter((r) => r.header?.kid === keys.device.id)
  if (recipients.length !== 1) return
  const result = await generalDecrypt(
    { ...encrypted, recipients },
    secret(keys.encryptionSecret, keys.device.encryptionKey),
    { keyManagementAlgorithms: ['ECDH-ES+A256KW'], contentEncryptionAlgorithms: ['A256GCM'] },
  )
  assert(result.protectedHeader?.typ === expected, 'Wrong private message type.')
  return Buffer.from(result.plaintext).toString('utf8')
}
