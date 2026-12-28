import { z } from 'zod'
import type { Service } from '../core/service'
import type { PhoneView } from './view'

const target = z.strictObject({
  id: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
  version: z.number().int().positive(),
})
const single = z.array(target).length(1)
const batch = z.array(target).min(1).max(10)
const request = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('chat'), targets: single, text: z.string().max(8000).trim().min(1) }),
  z.strictObject({
    op: z.literal('edit'),
    targets: single,
    text: z
      .string()
      .max(50000)
      .refine((s) => !!s.trim()),
  }),
  z.strictObject({ op: z.literal('approve'), targets: batch, confirmed: z.literal(true) }),
  z.strictObject({ op: z.literal('send'), targets: batch, confirmed: z.literal(true) }),
])

export async function act(
  view: PhoneView,
  accountId: string,
  service: Service,
  input: unknown,
  valid: () => boolean,
): Promise<void> {
  const parsed = request.safeParse(input)
  if (!parsed.success || !valid()) throw Error('Invalid phone action.')
  const action = parsed.data
  if (new Set(action.targets.map((t) => t.id)).size !== action.targets.length)
    throw Error('Duplicate selection.')
  const settings = service.settings
  const lease = view.begin(accountId, settings, service.phoneItems(), action.op, action.targets)
  const check = () => {
    if (!valid() || settings !== service.settings) throw Error('Phone disconnected.')
    lease.check()
  }
  let applied = 0
  const guard = {
    check,
    saved: (t: (typeof lease.rows)[number]) => {
      lease.saved(t)
      applied++
    },
  }
  try {
    check()
    const { id, version } = lease.rows[0]
    switch (action.op) {
      case 'chat':
        await service.chat(id, version, action.text, guard)
        break
      case 'edit':
        await service.edit(id, version, action.text, guard)
        break
      case 'approve':
        for (const row of lease.rows) {
          check()
          await service.approveDraft(row.id, row.version, guard)
        }
        break
      case 'send':
        await service.act(
          lease.rows.map((row) => ({ id: row.id, version: row.version, action: 'send' })),
          check,
          (count) => {
            check()
            return action.confirmed && action.targets.length === count
          },
        )
        break
    }
    // AI preparation can return without a save if the draft changed or generation failed.
    if (action.op !== 'send' && applied !== lease.rows.length) throw Error('Draft changed.')
  } catch {
    // Desktop errors can include internal ticket IDs, paths and helpdesk responses.
    throw Error('Action stopped. Check the desktop before retrying.')
  } finally {
    lease.finish()
  }
}
