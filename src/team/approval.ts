import { z } from 'zod'
import { issuePolicy, verifyPolicy, opaque } from '../security'
import { agents } from '../agents/catalog'
import { cloudSync } from './organizationChat'
import type { Trust } from './trust'

const result = z.object({
  state: z.enum(['pending', 'idle', 'issue', 'waiting', 'ready']),
  code: z
    .string()
    .regex(/^[a-f0-9]{8}$/)
    .optional(),
  until: z.number().optional(),
  signed: z.string().max(54000).optional(),
  revision: z.string().uuid().optional(),
  pin: z.string().optional(),
  issuer: z.boolean().optional(),
  members: z
    .array(
      z.object({
        user: z.string().regex(/^[a-f0-9]{64}$/),
        owner: z.boolean(),
        device: z.strictObject({
          id: z.string(),
          signingKey: z.string(),
          encryptionKey: z.string(),
          name: z.string(),
        }),
      }),
    )
    .max(20)
    .optional(),
})
export async function collectApproval(
  trust: Trust,
  workspace: string,
  scope: string,
  subject: string,
  owner: boolean,
  post: (publish?: { signed: string; revision: string }) => Promise<unknown>,
) {
  let r = result.parse(await post())
  const { device, signingSecret, encryptionSecret } = trust.keys
  if (r.state === 'issue') {
    if (
      !owner ||
      !r.issuer ||
      !r.revision ||
      r.pin !== device.signingKey ||
      !r.members?.some((m) => m.owner && m.user === subject && m.device.id === device.id)
    )
      throw Error()
    if (trust.status().pinned && trust.status().pinned !== r.pin) throw Error()
    const signed = await issuePolicy(
      {
        company: workspace,
        signingSecret,
        encryptionSecret,
        signingKey: device.signingKey,
        encryptionKey: device.encryptionKey,
      },
      {
        modes: ['cloud'],
        providers: [...agents],
        endpoints: [{ mode: 'cloud', url: cloudSync }],
        allowExport: true,
        members: r.members.map((m) => ({
          device: m.device,
          departments: [scope],
          access: {
            user: m.user,
            company: 'reader',
            departments: [{ scope, role: m.owner ? 'publisher' : 'reader' }],
          },
        })),
      },
      r.signed,
    )
    r = result.parse(await post({ signed, revision: r.revision }))
    if (r.signed !== signed) throw Error()
  }
  if (r.state === 'ready') {
    if (!r.pin || !r.signed) throw Error()
    if (!trust.hasSigned(r.signed)) {
      const p = await verifyPolicy(r.signed, r.pin)
      if (
        p.company !== workspace ||
        !p.members.some((m) => m.device.signingKey === r.pin) ||
        !p.members.some((m) => m.device.id === device.id && m.access?.user === subject) ||
        p.members.some((m) => m.departments.length !== 1 || m.departments[0] !== scope)
      )
        throw Error()
      await opaque(p, trust.keys, scope, 'verify')
      await trust.install(r.pin, r.signed)
    }
  }
  return { state: r.state, code: r.code, until: r.until }
}
