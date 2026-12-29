import type { NavigationPatch, ProfileAppearance } from '@beecount/api-client'
import { isValidAccountIcon } from '@beecount/web-features'
import { defaultNavigation, navigationKey, restoreNavigation, savedNavigation, type TopNavItem } from './topNavigation'

type Icons = NonNullable<NavigationPatch['ledger_icons']>
export type NavigationWrite = NavigationPatch & { initialize_preferences?: boolean }

export const serializeItems = (items: TopNavItem[]) => items.map(({ key, visible }) => ({ key, visible }))

function readJSON(key: string) {
  try { return JSON.parse(window.localStorage.getItem(key) ?? 'null') }
  catch { return null }
}

function safeIcons(raw: unknown): Icons {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  return Object.fromEntries(Object.entries(raw).filter(([id, icon]) =>
    id.length > 0 && id.length <= 128 && !/[\u0000-\u001f\u007f]/.test(id) &&
    (icon === null || (typeof icon === 'string' && icon !== '' && isValidAccountIcon(icon))),
  ))
}

function sameNavigation(a: NavigationPatch['web_navigation'], b: NavigationPatch['web_navigation']) {
  return a?.length === b?.length && a?.every((item, i) =>
    item.key === b?.[i].key && item.visible === b[i].visible)
}

// The profile may arrive from the shell cache, a PATCH response or a live
// profile_change refetch. Each field has its own monotonic server revision.
export class NavigationSync {
  private readonly iconKey: string
  readonly pendingKey: string
  private navigation: TopNavItem[] | null
  private icons: Icons
  private navVersion = 0
  private iconVersion = 0
  private pending: NavigationPatch = {}
  private imported = false
  private legacy: NavigationPatch = {}

  constructor(private readonly uid: string | null) {
    this.iconKey = 'beecount.ledgerIcons:' + uid
    this.pendingKey = 'beecount.navigation.pending:' + uid
    this.navigation = uid ? savedNavigation(uid) : null
    this.icons = uid ? safeIcons(readJSON(this.iconKey)) : {}
    if (uid) this.loadPending()
  }

  loadPending() {
    const stored = readJSON(this.pendingKey)
    const items = restoreNavigation(stored?.web_navigation)
    this.pending = { ledger_icons: safeIcons(stored?.ledger_icons) }
    if (items) this.pending.web_navigation = serializeItems(items)
  }

  get view() {
    const merged = { ...this.icons, ...this.pending.ledger_icons }
    const icons = new Map<string, string>()
    for (const [key, icon] of Object.entries(merged)) if (icon) icons.set(key, icon)
    return { items: restoreNavigation(this.pending.web_navigation) ?? this.navigation ?? defaultNavigation(), icons }
  }

  // Persist explicit edits before starting network I/O. Old browser snapshots
  // are imported separately, with server-side "only if missing" semantics.
  edit(change: NavigationPatch) {
    if (change.web_navigation) {
      this.pending.web_navigation = change.web_navigation
      delete this.legacy.web_navigation
    }
    for (const [id, value] of Object.entries(change.ledger_icons ?? {})) {
      this.pending.ledger_icons = { ...this.pending.ledger_icons, [id]: value }
      delete this.legacy.ledger_icons?.[id]
    }
  }

  receive(remote?: ProfileAppearance | null) {
    const nav = restoreNavigation(remote?.web_navigation)
    const icons = safeIcons(remote?.ledger_icons)
    if (!this.imported) {
      this.imported = true
      if (!nav && this.navigation && !this.pending.web_navigation) {
        this.legacy.web_navigation = serializeItems(this.navigation)
      }
      this.legacy.ledger_icons = Object.fromEntries(Object.entries(this.icons)
        .filter(([id]) => !Object.prototype.hasOwnProperty.call(icons, id) &&
          !Object.prototype.hasOwnProperty.call(this.pending.ledger_icons ?? {}, id)))
    }
    if (nav && (remote?.web_navigation_version ?? 0) >= this.navVersion) {
      this.navVersion = remote?.web_navigation_version ?? 0
      this.navigation = nav
      delete this.legacy.web_navigation
    }
    if (remote?.ledger_icons && (remote.ledger_icons_version ?? 0) >= this.iconVersion) {
      this.iconVersion = remote.ledger_icons_version ?? 0
      for (const id of Object.keys(icons)) delete this.legacy.ledger_icons?.[id]
      this.icons = { ...this.legacy.ledger_icons, ...icons }
    }
  }

  next(): NavigationWrite | null {
    for (const edits of [this.pending, this.legacy]) {
      const entries = Object.entries(edits.ledger_icons ?? {}).slice(0, 256)
      if (edits.web_navigation || entries.length) {
        const change: NavigationWrite = {}
        if (edits === this.legacy) change.initialize_preferences = true
        if (edits.web_navigation) change.web_navigation = edits.web_navigation
        if (entries.length) change.ledger_icons = Object.fromEntries(entries)
        return change
      }
    }
    return null
  }

  // Older servers ignore unknown top-level fields even on HTTP 200.
  // Only retire the exact edits the server accepted, never a newer draft.
  acknowledge(sent: NavigationWrite, remote?: ProfileAppearance | null): boolean {
    if (sent.web_navigation && (!remote?.web_navigation_version ||
      !(sent.initialize_preferences ? restoreNavigation(remote.web_navigation) :
        sameNavigation(sent.web_navigation, remote.web_navigation)))) return false
    const entries = Object.entries(sent.ledger_icons ?? {})
    for (const [id, value] of entries) {
      if (!remote?.ledger_icons_version || !Object.prototype.hasOwnProperty.call(remote.ledger_icons ?? {}, id) ||
        (!sent.initialize_preferences && remote.ledger_icons?.[id] !== value)) return false
    }
    if (!sent.initialize_preferences) {
      if (sent.web_navigation && sameNavigation(sent.web_navigation, this.pending.web_navigation)) {
        delete this.pending.web_navigation
      }
      for (const [id, value] of entries) {
        if (this.pending.ledger_icons?.[id] === value) delete this.pending.ledger_icons[id]
      }
    }
    this.receive(remote)
    return true
  }

  persist() {
    if (!this.uid) return false
    try {
      const storage = window.localStorage
      const dirty = this.pending.web_navigation || Object.keys(this.pending.ledger_icons ?? {}).length
      if (dirty) storage.setItem(this.pendingKey, JSON.stringify(this.pending))
      if (this.navigation) storage.setItem(navigationKey(this.uid), JSON.stringify(serializeItems(this.navigation)))
      if (Object.keys(this.icons).length) storage.setItem(this.iconKey, JSON.stringify(this.icons))
      if (!dirty) storage.removeItem(this.pendingKey)
      return true
    } catch { return false }
  }
}
