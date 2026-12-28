import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, rm, writeFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CompactSign, compactVerify } from 'jose'
import { createPrivateKey, createPublicKey } from 'node:crypto'
import {
  createAdmin,
  createDevice,
  issuePolicy,
  verifyPolicy,
  opaque,
  seal,
  open,
  recoverAdmin,
  backupAdmin,
  type PolicyInput,
} from '../src/security'
import { runAdmin } from '../src/security/admin'
const scope = JSON.stringify(['liveagent', 'https://test.example', 'support'])
const context = { id: 'case-secret', revision: 'revision-secret', department: scope }
function fixture() {
  const owner = createAdmin('Example'),
    alice = createDevice('Alice'),
    bob = createDevice('Bob'),
    eve = createDevice('Eve')
  const options: PolicyInput = {
    modes: ['node'],
    providers: ['codex'],
    endpoints: [{ mode: 'node', url: 'https://demo.example', pin: 'pin' }],
    requireTeam: true,
    members: [
      { device: alice.device, departments: [scope] },
      { device: bob.device, departments: [scope] },
      { device: eve.device, departments: [] },
    ],
  }
  return { owner, alice, bob, eve, options }
}
test('device-signed replies and company-wide notes respect policy grants and ticket context', async () => {
  const { owner, alice, bob, eve, options } = fixture()
  const signed = await issuePolicy(owner, options)
  assert.ok(!signed.includes(owner.signingSecret))
  const p = await verifyPolicy(signed, owner.signingKey)
  assert.equal(p.allowExport, false)
  assert.equal(p.allowSharedFolders, false)
  assert.equal(p.requireTeam, true)
  assert.deepEqual(p.endpoints, options.endpoints)
  assert.throws(() => p.members[2].departments.push(scope))
  const plaintext = 'Dobrý deň, 🌎'
  const value = await seal(p, alice, context, plaintext)
  assert.notEqual(value, await seal(p, alice, context, plaintext))
  assert.equal(await open(p, bob, context, value), plaintext)
  await assert.rejects(open(p, eve, context, value), /approved/)
  await assert.rejects(seal(p, eve, context, plaintext), /approved/)
  await assert.rejects(open({ ...p }, bob, context, value), /Verify/)
  for (const key of ['id', 'revision', 'department'])
    await assert.rejects(open(p, bob, { ...context, [key]: 'different' }, value))
  await assert.rejects(open(p, bob, context, value.slice(0, -8) + 'AAAAAAAA'))
  const company = { ...context, department: '' }
  assert.equal(await open(p, eve, company, await seal(p, alice, company, plaintext)), plaintext)
  await assert.rejects(seal(p, { ...alice, signingSecret: bob.signingSecret }, context, plaintext))
  // Even another authorized device cannot claim authorship by re-signing a captured ciphertext.
  const { payload } = await compactVerify(
    value,
    createPublicKey({
      type: 'spki',
      format: 'der',
      key: Buffer.from(alice.device.signingKey, 'base64url'),
    }),
  )
  const forged = await new CompactSign(payload)
    .setProtectedHeader({ alg: 'EdDSA', typ: 'inbox-signature-v1', kid: bob.device.id })
    .sign(
      createPrivateKey({
        type: 'pkcs8',
        format: 'der',
        key: Buffer.from(bob.signingSecret, 'base64url'),
      }),
    )
  await assert.rejects(open(p, bob, context, forged), /context mismatch/)
})
test('new epoch excludes revoked devices and rotates content while retaining opaque claim keys', async () => {
  const { owner, alice, bob, eve, options } = fixture()
  const first = await issuePolicy(owner, options)
  const p = await verifyPolicy(first, owner.signingKey)
  const old = await seal(p, alice, context, 'Original')
  const index = await opaque(p, bob, scope, 'case')
  assert.equal(index, await opaque(p, alice, scope, 'case'))
  assert.notEqual(index, await opaque(p, bob, '', 'case'))
  const members = options.members.slice(1)
  const second = await issuePolicy(owner, { ...options, members }, first)
  const next = await verifyPolicy(second, owner.signingKey, 2)
  assert.equal(next.epoch, 2)
  assert.equal(index, await opaque(next, bob, scope, 'case'))
  await assert.rejects(verifyPolicy(first, owner.signingKey, 2), /rollback/)
  await assert.rejects(open(next, bob, context, old))
  const fresh = await seal(next, bob, context, 'Current')
  await assert.rejects(open(next, alice, context, fresh), /approved/)
  await assert.rejects(open(p, alice, context, fresh))
  await assert.rejects(opaque(next, eve, scope, 'case'))
  const third = await issuePolicy(owner, { ...options, members: [] }, second)
  const fourth = await issuePolicy(owner, { ...options, members }, third)
  assert.equal(index, await opaque(await verifyPolicy(fourth, owner.signingKey), bob, scope, 'case'))
})
test('pin, device fingerprint, endpoints and expiry are checked, including after installation', async (t) => {
  const { owner, options, alice } = fixture()
  const signed = await issuePolicy(owner, { ...options, validUntil: Date.now() + 60000 })
  const p = await verifyPolicy(signed, owner.signingKey)
  await assert.rejects(verifyPolicy(signed, createAdmin('Example').signingKey))
  await assert.rejects(verifyPolicy(signed.replace(/^./, 'X'), owner.signingKey))
  await assert.rejects(
    issuePolicy(owner, { ...options, endpoints: [{ mode: 'node', url: 'http://evil.example' }] }),
  )
  await assert.rejects(
    issuePolicy(owner, { ...options, members: [...options.members, options.members[0]] }),
  )
  await assert.rejects(
    issuePolicy(owner, {
      ...options,
      members: [{ device: { ...alice.device, id: createDevice('X').device.id }, departments: [] }],
    }),
  )
  t.mock.method(Date, 'now', () => p.validUntil)
  await assert.rejects(opaque(p, alice, scope, 'case'), /expired/)
  await assert.rejects(verifyPolicy(signed, owner.signingKey), /expired/)
  const renewed = await issuePolicy(owner, options, signed)
  assert.equal((await verifyPolicy(renewed, owner.signingKey)).epoch, 2)
})
test('offline admin bootstrap, grant, encrypted recovery, revoke and file protections', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'example-admin-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const admin = join(dir, 'owner'),
    code = join(dir, 'code'),
    restored = join(dir, 'restored')
  const backup = join(admin, 'backup.jwe'),
    policy = join(admin, 'policy.jws'),
    device = join(dir, 'device.json'),
    cfg = join(dir, 'settings.json')
  const read = (file: string) => readFile(file, 'utf8')
  await runAdmin(['bootstrap', 'Company', admin, code])
  await assert.rejects(runAdmin(['bootstrap', 'Company', admin, code]))
  if (process.platform !== 'win32') assert.equal((await stat(code)).mode & 0o077, 0)
  const pin = await read(join(admin, 'company.pub'))
  const { alice } = fixture()
  await writeFile(device, JSON.stringify(alice.device))
  await writeFile(cfg, JSON.stringify({ modes: ['peer'], providers: ['claude'], allowExport: true }))
  await runAdmin(['configure', admin, cfg])
  await assert.rejects(runAdmin(['approve', admin, device, 'bad fingerprint', scope]))
  await runAdmin(['approve', admin, device, alice.device.id, scope])
  const html = join(dir, 'owner.html')
  await runAdmin(['permission-editor', admin, html])
  const page = await read(html)
  assert.ok(page.includes(alice.device.id))
  assert.doesNotMatch(page, /signingSecret|encryptionSecret|wrapped|recoveryCode/)
  const permissions = [
    {
      user: 'alice',
      devices: [alice.device.id],
      company: 'reader',
      departments: [{ scope: JSON.parse(scope), role: 'publisher' }],
    },
  ]
  await writeFile(cfg, JSON.stringify(permissions))
  await runAdmin(['permissions', admin, cfg])
  await writeFile(cfg, JSON.stringify([...permissions, ...permissions]))
  await assert.rejects(runAdmin(['permissions', admin, cfg]))
  permissions[0].departments[0].scope[2] = 'forbidden'
  await writeFile(cfg, JSON.stringify(permissions))
  await assert.rejects(runAdmin(['permissions', admin, cfg]))
  const p = await verifyPolicy(await read(policy), pin, 4)
  assert.equal(p.members[0].access?.company, 'reader')
  assert.equal(p.members[0].access?.departments[0].role, 'publisher')
  assert.equal(p.allowExport, true)
  assert.equal(p.members[0].device.id, alice.device.id)
  await assert.rejects(
    recoverAdmin(await read(backup), (await backupAdmin(createAdmin('Other'))).recoveryCode),
  )
  await runAdmin(['recover', backup, code, policy, restored])
  await runAdmin(['revoke', restored, alice.device.id])
  const next = await verifyPolicy(await read(join(restored, 'policy.jws')), pin, 4)
  assert.equal(next.members.length, 0)
})
