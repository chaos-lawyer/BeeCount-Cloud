import type { AccountGroups, CustomAccountGroup, SystemAccountGroup } from '@beecount/api-client'

export const emptyAccountGroups: AccountGroups = { version: 0, groups: [], default_icons: {} }

export function newAccountGroup(): CustomAccountGroup {
  // crypto.randomUUID requires HTTPS; private network deployments can use getRandomValues.
  const id = crypto.randomUUID?.() ?? 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (ch) => {
    const random = crypto.getRandomValues(new Uint8Array(1))[0]
    return (ch === 'x' ? random & 15 : (random & 3) | 8).toString(16)
  })
  return { id, name: '', icon: null, account_ids: [] }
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
  return { ...layout, groups: layout.groups.filter((group) => group.id !== id) }
}

export function setSystemGroupIcon(
  layout: AccountGroups, preset: SystemAccountGroup, icon: string | null
): AccountGroups {
  const default_icons = { ...layout.default_icons }
  if (icon) default_icons[preset] = icon
  else delete default_icons[preset]
  return { ...layout, default_icons }
}
