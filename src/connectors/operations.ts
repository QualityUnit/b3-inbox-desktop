import { checkOperation, type Operation } from '../core/ticketActions'
export const toolNames: Partial<Record<Operation['kind'], string>> = {
  resolve: 'resolve_ticket',
  postpone: 'postpone_ticket',
  answered: 'mark_ticket_answered',
  spam: 'mark_as_spam',
  notSpam: 'mark_as_not_spam',
  reopen: 'reopen_ticket',
  delete: 'delete_ticket',
  restore: 'undelete_ticket',
  unassign: 'assign_ticket',
  transfer: 'transfer_ticket',
  note: 'add_note',
  summary: 'submit_ticket_summary',
  addTags: 'add_tags_to_ticket',
  removeTags: 'remove_tags_from_ticket',
  clearField: 'delete_ticket_field_value',
  field: 'set_ticket_field_value',
  assign: 'assign_ticket',
}
export function command(ticketId: string, op: Operation) {
  checkOperation(op)
  const v = op.value?.trim() || ''
  const make = (fields: Record<string, unknown> = {}) => ({
    name: toolNames[op.kind]!,
    arguments: { ticketId, ...fields },
  })
  const values = () => v.split(',').map((s) => s.trim())
  switch (op.kind) {
    case 'resolve':
      return make({ silent: true })
    case 'postpone':
      return make({
        postponeUntil: new Date(op.until!).toISOString().replace(/\.\d{3}Z$/, 'Z'),
        ...(v ? { note: v } : {}),
      })
    case 'answered':
    case 'spam':
    case 'notSpam':
    case 'reopen':
    case 'delete':
    case 'restore':
      return make()
    case 'assign':
    case 'unassign':
      return make({ agentId: op.kind === 'assign' ? v : null })
    case 'transfer':
      return make({ departmentId: v })
    case 'note':
      return make({ text: v })
    case 'summary':
      return make({ summary: v })
    case 'addTags':
      return make({ tags: values() })
    case 'removeTags':
      return make({ tags: values() })
    case 'clearField':
      return make({ fieldId: v })
    case 'field':
      return make({
        definitionCode: op.code!.trim(),
        [op.format!]:
          op.format === 'booleanValue'
            ? v === 'true'
            : op.format === 'multiValue'
              ? values()
              : op.format === 'postalAddress'
                ? JSON.parse(v)
                : v,
      })
    default:
      throw Error('Unsupported LiveAgent action.')
  }
}
