import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { Item, Settings } from '../types'
import type { Trust } from '../team/trust'

const actions = z.enum(['chat', 'edit', 'approve', 'send'])
export type PhoneAction = z.infer<typeof actions>
type Target = { id: string; version: number }

function available(t: Item, settings: Settings, permissions: PhoneAction[]) {
  if (t.team?.alternatives?.length) return []
  return permissions.filter((op) => {
    if (op === 'approve')
      return !!(
        t.draft?.body.trim() &&
        t.team?.reviewRequired &&
        t.team.canApprove &&
        !t.team.approvedBy
      )
    if (op === 'send')
      return !!(
        (settings.mode === 'demo' || settings.liveWrites) &&
        t.draft?.body.trim() &&
        (!t.team?.reviewRequired || t.team.approvedBy)
      )
    return true
  })
}

// Grants follow only exact versions saved by the paired phone. Other edits require new consent.
export class PhoneView {
  private active?: {
    account: string
    host: string
    source: Settings['mode']
    policy: ReturnType<Trust['policy']>
    selected: Map<string, { handle: string; version: number }>
    permissions: PhoneAction[]
    calling: boolean
    busy: boolean
  }
  constructor(private trust: Trust) {}
  reset() {
    this.active = undefined
  }
  select(
    account: string,
    settings: Settings,
    items: Item[],
    selected: Target[],
    permissions: PhoneAction[] = [],
    calling = false,
  ) {
    this.reset()
    const policy = this.trust.policy()
    const requested = z.array(actions).max(4).parse(permissions)
    if (
      !account ||
      !Array.isArray(selected) ||
      (!calling && selected.length < 1) ||
      selected.length > 10 ||
      new Set(requested).size !== requested.length ||
      (policy &&
        (!policy.allowMobile || requested.some((op) => !policy.allowMobileActions?.includes(op))))
    )
      throw Error('Mobile review is unavailable.')
    const grants = new Map(
      selected.map(({ id, version }) => [
        id,
        { handle: randomBytes(16).toString('base64url'), version },
      ]),
    )
    this.active = {
      account,
      policy,
      calling,
      selected: grants,
      permissions: requested,
      host: settings.host,
      source: settings.mode,
      busy: false,
    }
    if (this.read(account, settings, items)?.items.length !== selected.length) {
      this.reset()
      throw Error('Check device permissions and select current drafts again.')
    }
  }
  private grant(account: string, settings: Settings) {
    const active = this.active
    if (!active) return
    try {
      if (
        active.account === account &&
        active.host === settings.host &&
        active.source === settings.mode &&
        active.policy === this.trust.policy()
      )
        return active
    } catch {
      // Expired or revoked company policy.
    }
    this.reset()
  }
  read(account: string, settings: Settings, items: Item[]) {
    const active = this.grant(account, settings)
    if (!active) return null
    const scopes = active.policy?.members.find(
      (m) => m.device.id === this.trust.keys.device.id,
    )?.departments
    const allowed = items.flatMap((t) => {
      const row = active.selected.get(t.id)
      if (
        !row ||
        row.version !== t.version ||
        !['ready', 'review'].includes(t.status) ||
        !t.draft?.body ||
        t.source !== settings.mode ||
        (active.policy && !scopes?.includes(JSON.stringify([t.source, settings.host, t.department])))
      )
        return []
      return [
        {
          id: row.handle,
          version: t.version,
          subject: t.subject,
          body: t.draft.body,
          actions: active.busy ? [] : available(t, settings, active.permissions),
        },
      ]
    })
    // An AI revision temporarily moves the selected ticket into "preparing".
    if (!allowed.length && !active.busy && !active.calling) {
      this.reset()
      return null
    }
    return { accountId: account, items: allowed }
  }
  begin(account: string, settings: Settings, items: Item[], op: PhoneAction, targets: Target[]) {
    const current = this.read(account, settings, items)
    const active = this.active
    if (!current || !active || active.busy) throw Error('Phone unavailable.')
    // Resolve every target before starting even the first write.
    const rows = targets.map(({ id, version }) => {
      const visible = current.items.find((t) => t.id === id && t.version === version)
      const row = items.find((t) => active.selected.get(t.id)?.handle === id && t.version === version)
      if (!row || !visible?.actions.includes(op)) throw Error('Review the latest draft.')
      return row
    })
    active.busy = true
    return {
      rows,
      check: () => {
        if (this.active !== active || this.grant(account, settings) !== active)
          throw Error('Phone disconnected.')
      },
      saved: (next: Item) => {
        const previous = rows.find((t) => t.id === next.id)
        const grant = active.selected.get(next.id)
        if (
          this.active === active &&
          previous &&
          grant &&
          grant.version === previous.version &&
          next.revision === previous.revision &&
          next.department === previous.department &&
          next.source === previous.source
        )
          grant.version = next.version
      },
      finish: () => {
        active.busy = false
      },
    }
  }
}
