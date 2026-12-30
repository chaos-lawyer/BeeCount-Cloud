import type { LedgerCategoryPreferences, ReadCategory } from '@beecount/api-client'

type CategoryLink = Pick<ReadCategory, 'id' | 'name' | 'kind' | 'level' | 'parent_name' | 'parent_sync_id'>

/** Stable identity is authoritative. Names only resolve clients without an ID. */
export function categoryParent<T extends CategoryLink>(row: CategoryLink, rows: readonly T[]): T | undefined {
  const candidates = rows.filter((parent) =>
    parent.id !== row.id && parent.kind === row.kind &&
    Number(parent.level ?? 1) === 1 && !parent.parent_sync_id && !parent.parent_name?.trim(),
  )
  const id = row.parent_sync_id?.trim()
  if (id) return candidates.find((parent) => parent.id === id)
  const name = row.parent_name?.trim()
  if (!name) return undefined
  const matches = candidates.filter((parent) => parent.name.trim() === name)
  return matches.length === 1 ? matches[0] : undefined
}

export function categoryIsChild(row: CategoryLink, parent: CategoryLink): boolean {
  if (row.id === parent.id) return false
  const id = row.parent_sync_id?.trim()
  if (id) return id === parent.id
  return row.kind === parent.kind && !!row.parent_name?.trim() && row.parent_name.trim() === parent.name.trim()
}

/** Keep unresolvable historical rows visible so they can be reattached/deleted. */
export function groupCategories<T extends CategoryLink>(rows: readonly T[]) {
  const topLevels: T[] = []
  const childrenByParent: Record<string, T[]> = {}
  for (const row of rows) {
    const parent = categoryParent(row, rows)
    if (parent) (childrenByParent[parent.id] ??= []).push(row)
    else topLevels.push(row)
  }
  return { topLevels, childrenByParent }
}

/** 记账默认分类与选择器共用同一套分组和排序。 */
export function categoryPickerGroups<T extends ReadCategory>(
  rows: readonly T[],
  kind: 'expense' | 'income',
) {
  const groups = groupCategories(rows.filter((row) => row.kind === kind))
  const compare = (a: T, b: T) =>
    (a.sort_order ?? 0) - (b.sort_order ?? 0) ||
    (a.name || '').localeCompare(b.name || '')
  groups.topLevels.sort(compare)
  for (const children of Object.values(groups.childrenByParent)) children.sort(compare)
  return groups
}

/** The settings list includes disabled rows. Only the order is applied here. */
export function ledgerCategoryGroups<T extends ReadCategory>(
  rows: readonly T[], kind: 'expense' | 'income', order: readonly string[],
) {
  const groups = categoryPickerGroups(rows, kind)
  if (!order.length) return groups
  const ranks = new Map(order.map((id, index) => [id, index]))
  // Stable sort keeps global order for siblings that have no explicit rank yet.
  const compare = (a: T, b: T) => (ranks.get(a.id) ?? order.length) - (ranks.get(b.id) ?? order.length)
  groups.topLevels.sort(compare)
  for (const children of Object.values(groups.childrenByParent)) children.sort(compare)
  return groups
}

/** A picker-only projection. Never mutate the global dictionary or filter historical records. */
export function recordingCategories<T extends ReadCategory>(
  rows: T[], preferences?: LedgerCategoryPreferences,
): T[] {
  const { disabled = [], order = [] } = preferences ?? {}
  if (!disabled.length && !order.length) return rows
  const hidden = new Set(disabled)
  const result: T[] = []
  const include = (row: T) => {
    if (!hidden.has(row.id)) result.push({ ...row, sort_order: result.length })
  }
  for (const kind of ['expense', 'income'] as const) {
    const { topLevels, childrenByParent } = ledgerCategoryGroups(rows, kind, order)
    for (const parent of topLevels) {
      if (hidden.has(parent.id)) continue
      include(parent)
      for (const child of childrenByParent[parent.id] ?? []) include(child)
    }
  }
  return result.concat(rows.filter(row => row.kind === 'transfer'))
}

/** Moving one set of siblings must not freeze the global order of unrelated groups. */
export function moveLedgerCategory(
  preferences: LedgerCategoryPreferences, siblings: readonly ReadCategory[], from: number, to: number,
): LedgerCategoryPreferences {
  if (from === to || !siblings[from] || !siblings[to]) return preferences
  const ids = siblings.map(row => row.id)
  const moved = ids.splice(from, 1)[0]
  ids.splice(to, 0, moved)
  const changed = new Set(ids)
  return { ...preferences, order: [...preferences.order.filter(id => !changed.has(id)), ...ids] }
}
