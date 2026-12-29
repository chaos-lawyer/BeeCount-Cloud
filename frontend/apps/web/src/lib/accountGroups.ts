import {
  ApiError, fetchProfileMe, patchAccountGroups,
  type AccountGroups, type CustomAccountGroup, type SystemAccountGroup
} from '@beecount/api-client'
import { accountGroupId, type AccountGroupChange } from '@beecount/web-features'

export const emptyAccountGroups: AccountGroups = { version: 0, groups: [], default_icons: {} }

export function canAssignAccountGroup(layout: AccountGroups, accountId: string | null, change: AccountGroupChange) {
  const current = accountGroupId(layout, accountId)
  return (current === change.from || current === change.to) &&
    (change.to === null || layout.groups.some((group) => group.id === change.to))
}

/** Only update this account's membership. Rebase once on unrelated profile edits, never replay the account write. */
export async function assignAccountGroup(
  token: string, layout: AccountGroups, accountId: string, change: AccountGroupChange
) {
  if (!canAssignAccountGroup(layout, accountId, change)) return null
  const update = (base: AccountGroups) => patchAccountGroups(token, {
    ...base,
    groups: base.groups.map((group) => {
      if (group.id === change.to) {
        return group.account_ids.includes(accountId) ? group : { ...group, account_ids: [...group.account_ids, accountId] }
      }
      if (group.id === change.from) return { ...group, account_ids: group.account_ids.filter((id) => id !== accountId) }
      return group
    })
  })
  try {
    return await update(layout)
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 409)) throw error
    const profile = await fetchProfileMe(token)
    const latest = profile.appearance?.account_groups
    if (!latest || !canAssignAccountGroup(latest, accountId, change)) return null
    if (accountGroupId(latest, accountId) === change.to) return profile
    return update(latest)
  }
}

export function newAccountGroup(): CustomAccountGroup {
  // crypto.randomUUID requires HTTPS; private network deployments can use getRandomValues.
  const id = crypto.randomUUID?.() ?? 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const random = crypto.getRandomValues(new Uint8Array(1))[0]
    return (ch === 'x' ? random & 15 : (random & 3) | 8).toString(16)
  })
  return { id, name: '', icon: null, account_ids: [] }
}

export function isDuplicateGroupName(
  layout: AccountGroups, draft: CustomAccountGroup, reserved: string[]
): boolean {
  const name = draft.name.trim().toLowerCase()
  // Legacy names can overlap a preset. Allow membership and icon edits until renamed.
  if (layout.groups.some((group) => group.id === draft.id && group.name.toLowerCase() === name)) return false
  return reserved.some((label) => label.toLowerCase() === name)
    || layout.groups.some((group) => group.id !== draft.id && group.name.toLowerCase() === name)
}

export function saveAccountGroup(layout: AccountGroups, draft: CustomAccountGroup): AccountGroups {
  const entry = { ...draft, name: draft.name.trim() }
  const members = new Set(entry.account_ids)
  const groups = layout.groups.map((group) => group.id === entry.id ? entry : {
    ...group,
    account_ids: group.account_ids.filter((id) => !members.has(id))
  })
  if (!groups.includes(entry)) groups.push(entry)
  return { ...layout, groups }
}

export function removeAccountGroup(layout: AccountGroups, id: string): AccountGroups {
  return {
    ...layout,
    groups: layout.groups.filter((group) => group.id !== id),
    group_order: layout.group_order?.filter((key) => key !== id)
  }
}

export function setDefaultGroupRemoved(layout: AccountGroups, id: SystemAccountGroup, removed: boolean): AccountGroups {
  const ids = new Set(layout.removed_defaults)
  if (removed) ids.add(id)
  else ids.delete(id)
  return {
    ...layout,
    removed_defaults: [...ids],
    group_order: removed ? layout.group_order?.filter((key) => key !== id) : layout.group_order
  }
}

/** Only replace slots belonging to this view. Keep hidden, unsynced and other groups' IDs in place. */
export function reorderVisible(
  order: string[] = [], ids: string[], from: number, to: number, includingHidden: string[] = []
): string[] {
  if (from === to || !ids[from] || !ids[to]) return order
  const slots = new Set([...order, ...includingHidden, ...ids])
  const visible = new Set(ids)
  const moved = ids.slice()
  const [item] = moved.splice(from, 1)
  moved.splice(to, 0, item)
  let index = 0
  return [...slots].map((id) => visible.has(id) ? moved[index++] : id)
}

export function setSystemGroupIcon(
  layout: AccountGroups, preset: SystemAccountGroup, icon: string | null
): AccountGroups {
  const default_icons = { ...layout.default_icons }
  if (icon) default_icons[preset] = icon
  else delete default_icons[preset]
  return { ...layout, default_icons }
}
