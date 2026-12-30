import { permissionsPage } from './permissions'
import { z } from 'zod'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  backupAdmin,
  createAdmin,
  issuePolicy,
  parseSettings,
  readAdminPolicy,
  recoverAdmin,
  type Admin,
  type Device,
  type PolicyInput,
} from './index'

const read = async (path: string) => (await readFile(path, 'utf8')).trim()
const save = (path: string, data: string) => writeFile(path, data, { flag: 'wx', mode: 0o600 })
const usage = 'See src/security/README.md for operator commands.'

async function initialize(dir: string, owner: Admin, backup: string, policy: string) {
  await mkdir(dir, { mode: 0o700 })
  await save(join(dir, 'admin.json'), JSON.stringify(owner))
  await save(join(dir, 'company.pub'), owner.signingKey)
  await save(join(dir, 'backup.jwe'), backup)
  await save(join(dir, 'policy.jws'), policy)
}

export async function runAdmin(args: string[]) {
  const [action, dir, ...params] = args
  if (action === 'bootstrap' && params.length === 2) {
    const owner = createAdmin(dir)
    const { backup, recoveryCode } = await backupAdmin(owner)
    const policy = await issuePolicy(owner, { members: [], modes: [], providers: [] })
    await save(params[1], recoveryCode)
    await initialize(params[0], owner, backup, policy)
    return
  }
  if (action === 'recover' && params.length === 3) {
    const backup = await read(dir)
    const owner = await recoverAdmin(backup, await read(params[0]))
    const policy = await read(params[1])
    await readAdminPolicy(owner, policy)
    await initialize(params[2], owner, backup, policy)
    return
  }
  if (!dir || !['approve', 'revoke', 'configure', 'permissions', 'permission-editor'].includes(action))
    throw Error(usage)
  const lock = join(dir, '.update-lock')
  await save(lock, '')
  try {
    const owner: Admin = JSON.parse(await read(join(dir, 'admin.json')))
    const file = join(dir, 'policy.jws')
    const previous = await read(file)
    const p = await readAdminPolicy(owner, previous)
    if (action === 'permission-editor' && params.length === 1) {
      await save(params[0], permissionsPage(p))
      return
    }
    let options: PolicyInput = {
      modes: p.modes,
      providers: p.providers,
      members: p.members,
      validUntil: p.validUntil,
      endpoints: p.endpoints,
      allowMobile: p.allowMobile,
      allowMobileActions: p.allowMobileActions,
      mobileRelay: p.mobileRelay,
      allowChat: p.allowChat,
      chatChannels: p.chatChannels,
      allowRemoteControl: p.allowRemoteControl,
      allowCalls: p.allowCalls,
      allowRelay: p.allowRelay,
      chatRetentionDays: p.chatRetentionDays,
      allowExport: p.allowExport,
      allowSharedFolders: p.allowSharedFolders,
      requireTeam: p.requireTeam,
    }
    if (action === 'permissions' && params.length === 1) {
      const role = z.enum(['reader', 'contributor', 'publisher'])
      const entries = z
        .array(
          z.strictObject({
            user: z.string(),
            devices: z.array(z.string()).min(1),
            company: role,
            departments: z.array(
              z.strictObject({ scope: z.tuple([z.string(), z.string(), z.string()]), role }),
            ),
          }),
        )
        .parse(JSON.parse(await read(params[0])))
      const ids = entries.flatMap((x) => x.devices)
      if (
        new Set(ids).size !== ids.length ||
        new Set(entries.map((x) => x.user)).size !== entries.length ||
        ids.some((id) => !p.members.some((m) => m.device.id === id))
      )
        throw Error('Check user and device assignments.')
      options.members = p.members.map(({ device, departments }) => {
        const entry = entries.find((x) => x.devices.includes(device.id))
        return {
          device,
          departments,
          access: entry
            ? {
                user: entry.user,
                company: entry.company,
                departments: entry.departments.map((x) => ({
                  scope: JSON.stringify(x.scope),
                  role: x.role,
                })),
              }
            : undefined,
        }
      })
    } else if (action === 'approve' && params.length >= 2) {
      const d: Device = JSON.parse(await read(params[0]))
      if (!d?.id || d.id !== params[1]) throw Error('Check the device fingerprint.')
      options.members = [
        ...p.members.filter((m) => m.device.id !== d.id),
        { device: d, departments: params.slice(2) },
      ]
    } else if (action === 'revoke' && params.length === 1) {
      options.members = p.members.filter((m) => m.device.id !== params[0])
      if (options.members.length === p.members.length) throw Error('Device not enrolled.')
    } else if (action === 'configure' && params.length === 1) {
      options = { ...options, ...parseSettings(JSON.parse(await read(params[0]))) }
    } else throw Error(usage)
    if (action === 'approve' || action === 'revoke')
      options.chatChannels = options.chatChannels
        ?.map((r) => ({
          ...r,
          members: r.members.filter((id) =>
            options.members.some((m) => m.device.id === id && m.departments.includes(r.scope)),
          ),
        }))
        .filter((r) => r.members.length)
    const signed = await issuePolicy(owner, options, previous)
    if (signed.length > 4000000) throw Error('Policy exceeds desktop size limit.')
    const temp = join(dir, randomUUID() + '.tmp')
    await save(temp, signed)
    await rename(temp, file)
  } finally {
    await unlink(lock)
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  runAdmin(process.argv.slice(2)).then(
    () => console.log('Company policy files ready.'),
    () => {
      console.error(
        'Policy operation failed. Verify the input, device fingerprint, policy expiry and file permissions. ' +
          usage,
      )
      process.exitCode = 1
    },
  )
}
