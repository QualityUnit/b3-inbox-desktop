import type { Snapshot, Item } from '../types'

export type FeedUpdate =
  | { stamp: string; snapshot: Snapshot }
  | {
      stamp: string
      base: string
      fields: Omit<Snapshot, 'items'>
      length: number
      changes: [number, Item][]
    }

// Preserve the historical question/first reply, first and last customer
// messages for topic analysis and the final entry for the review list.
export function preview(item: Item): Item {
  const { messages } = item
  const firstAgent = messages.findIndex((m) => m.role === 'agent')
  const first = messages.findIndex((m) => m.role === 'customer')
  const last = messages.findLastIndex((m) => m.role === 'customer')
  const visible = messages.filter(
    (m, i) =>
      i === firstAgent ||
      i === first ||
      i === last ||
      i === messages.length - 1 ||
      (i < firstAgent && m.role === 'customer'),
  )
  if (visible.length === messages.length && !item.evidence?.length && !item.chat?.length) return item
  return { ...item, messages: visible, evidence: [], chat: [], previewOnly: true }
}

// Keep one baseline. If the renderer missed a response or changed accounts,
// the next poll is a full snapshot, never a patch against an unknown version.
export class SnapshotFeed {
  private last?: {
    stamp: string
    meta: string
    items: Item[]
    account: string
    project: string
    workspace?: string
  }
  private revision = 0
  poll(previous: string, snapshot: Snapshot): FeedUpdate | null {
    const { items, ...fields } = snapshot
    const meta = JSON.stringify(fields)
    const old = this.last
    const compatible =
      old &&
      old.workspace === snapshot.workspaceId &&
      old.account === snapshot.accountId &&
      old.project === snapshot.projectId &&
      old.items.length > 200 === items.length > 200 &&
      previous === old.stamp
    const changes: [number, Item][] = []
    if (compatible) {
      for (let i = 0; i < items.length; i++) {
        if (items[i] !== old.items[i])
          changes.push([i, items.length > 200 ? preview(items[i]) : items[i]])
      }
      if (!changes.length && old.items.length === items.length && old.meta === meta) return null
    }
    const stamp = String(++this.revision)
    this.last = {
      stamp,
      meta,
      items,
      workspace: snapshot.workspaceId,
      account: snapshot.accountId,
      project: snapshot.projectId,
    }
    if (!compatible || changes.length > items.length / 2)
      return {
        stamp,
        snapshot: items.length > 200 ? { ...fields, items: items.map(preview) } : snapshot,
      }
    return { stamp, base: previous, fields, length: items.length, changes }
  }
}
export function mergeFeed(
  previous: { stamp: string; snapshot: Snapshot } | undefined,
  update: FeedUpdate,
) {
  if ('snapshot' in update) return update
  if (
    !previous ||
    previous.stamp !== update.base ||
    previous.snapshot.workspaceId !== update.fields.workspaceId ||
    previous.snapshot.accountId !== update.fields.accountId ||
    previous.snapshot.projectId !== update.fields.projectId
  )
    throw Error('Workspace changed. Refresh the inbox.')
  const before = previous.snapshot.items
  const items =
    update.changes.length || before.length !== update.length ? before.slice(0, update.length) : before
  for (const [index, ticket] of update.changes) items[index] = ticket
  return { stamp: update.stamp, snapshot: { ...update.fields, items } }
}
