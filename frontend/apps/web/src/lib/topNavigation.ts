import { NAV_GROUPS, type AppSection, type NavItem } from '@beecount/web-features'

const primary = NAV_GROUPS.find(group => group.key === 'bookkeeping')!.items
const tools: NavItem[] = [
  { key: 'budgets', labelKey: 'nav.budgets' },
  { key: 'recurring', labelKey: 'nav.recurring' },
  { key: 'reconciliation', labelKey: 'nav.reconciliation' },
  { key: 'ledgers', labelKey: 'nav.ledgers' },
  { key: 'attachments', labelKey: 'attachments.title' },
]
const available = [...primary, ...tools]

export type TopNavItem = NavItem & { visible: boolean }

export function defaultNavigation(): TopNavItem[] {
  return available.map(item => ({ ...item, visible: primary.includes(item) }))
}

// Only accept known bookkeeping destinations. Settings and admin routes have
// separate menus and must never be restored from an old browser preference.
export function restoreNavigation(value: unknown): TopNavItem[] | null {
  if (!Array.isArray(value)) return null
  const remaining = new Map(defaultNavigation().map(item => [item.key, item]))
  const entries: TopNavItem[] = []
  for (const entry of value) {
    const item = remaining.get(entry?.key)
    if (!item || typeof entry.visible !== 'boolean') continue
    entries.push({ ...item, visible: entry.visible })
    remaining.delete(item.key)
  }
  return entries.length ? [...entries, ...remaining.values()] : null
}

export function navigationKey(userId: string) {
  return 'beecount.navigation.v1:' + userId
}

function read(key: string): unknown {
  try { return JSON.parse(window.localStorage.getItem(key) ?? 'null') }
  catch { return null }
}

export function loadNavigation(userId: string | null): TopNavItem[] {
  return (userId && savedNavigation(userId)) || defaultNavigation()
}

export function savedNavigation(userId: string): TopNavItem[] | null {
  const saved = restoreNavigation(read(navigationKey(userId)))
  if (saved) return saved
  // Inherit tool shortcuts in their original visual order on the first visit.
  const pinned = read('tools:pinned:' + userId)
  if (!Array.isArray(pinned) || !tools.some(item => pinned.includes(item.key))) return null
  return defaultNavigation()
    .map(item => ({ ...item, visible: item.visible || pinned.includes(item.key) }))
    .sort((a, b) => Number(b.visible) - Number(a.visible))
}

export function moveNavItem(items: TopNavItem[], key: AppSection, to: number) {
  const from = items.findIndex(item => item.key === key)
  if (from < 0 || from === to || to < 0 || to >= items.length) return items
  const next = items.slice()
  next.splice(to, 0, ...next.splice(from, 1))
  return next
}

/** Reserve the More trigger before fitting translated labels in their saved order. */
export function countFittingLinks(availableWidth: number, widths: number[], gap: number) {
  let space = availableWidth
  for (let i = 0; i < widths.length; i++) {
    space -= widths[i] + gap
    if (widths[i] <= 0 || space < 0) return i
  }
  return widths.length
}
