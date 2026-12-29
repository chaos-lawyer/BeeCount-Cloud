import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NavigationSync, serializeItems } from './lib/navigationSync'
import { defaultNavigation, navigationKey } from './lib/topNavigation'

const nav = serializeItems(defaultNavigation().reverse())
const keys = { nav: navigationKey('alice'), icons: 'beecount.ledgerIcons:alice' }
const storage = new Map<string, string>()
const save = (key: string, value: unknown) => storage.set(key, JSON.stringify(value))
beforeEach(() => {
  storage.clear()
  vi.stubGlobal('window', { localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  } })
})
afterEach(() => vi.unstubAllGlobals())

describe('用户导航和账本图标同步', () => {
  it('新浏览器无配置时不写默认值，云端顺序和账本标识落本地', () => {
    const sync = new NavigationSync('alice')
    sync.receive(null)
    expect(sync.next()).toBeNull()
    sync.receive({ web_navigation: nav, web_navigation_version: 1, ledger_icons: { x: 'emoji:🚄' }, ledger_icons_version: 2 })
    expect(sync.persist()).toBe(true)
    const next = new NavigationSync('alice')
    expect(serializeItems(next.view.items)).toEqual(nav)
    expect(next.view.icons.get('x')).toBe('emoji:🚄')
    expect(new NavigationSync('bob').view.icons.size).toBe(0)
    expect(new NavigationSync('bob').view.items).toEqual(defaultNavigation())
  })

  it('只导入云端缺失项，并遵循其他设备先完成的迁移和恢复默认操作', () => {
    save(keys.nav, nav)
    save(keys.icons, { home: 'gift', trip: 'emoji:🚄', reset: 'vip', bad: 'file:///x' })
    const sync = new NavigationSync('alice')
    sync.receive({ ledger_icons_version: 1, ledger_icons: { home: 'vip', reset: null } })
    expect(sync.next()).toEqual({ initialize_preferences: true, web_navigation: nav, ledger_icons: { trip: 'emoji:🚄' } })
    const other = { web_navigation: [...nav].reverse(), web_navigation_version: 1,
      ledger_icons: { home: 'vip', reset: null, trip: 'gift' }, ledger_icons_version: 2 }
    expect(sync.acknowledge(sync.next()!, other)).toBe(true)
    expect(sync.view.items).toEqual(defaultNavigation())
    expect([...sync.view.icons]).toEqual([['home', 'vip'], ['trip', 'gift']])
    expect(sync.next()).toBeNull()
  })

  it('仍可迁移旧版固定工具，已同步的顺序优先', () => {
    save('tools:pinned:alice', ['budgets', 'admin-users'])
    const sync = new NavigationSync('alice')
    sync.receive(null)
    const first = sync.next()!
    expect(first.web_navigation?.filter(i => i.visible).map(i => i.key)).toEqual([
      'overview', 'transactions', 'accounts', 'categories', 'tags', 'budgets',
    ])
    sync.receive({ web_navigation: nav, web_navigation_version: 1 })
    expect(sync.next()).toBeNull()
    expect(serializeItems(sync.view.items)).toEqual(nav)
  })

  it('离线修改和重置跨重启保留，旧服务返回 200 也不会丢弃待同步内容', () => {
    const sync = new NavigationSync('alice')
    sync.receive({ ledger_icons: { x: 'gift' }, ledger_icons_version: 2 })
    sync.edit({ web_navigation: nav, ledger_icons: { x: null, y: 'vip' } })
    sync.persist()
    const next = new NavigationSync('alice')
    expect(next.view.icons.has('x')).toBe(false)
    expect(next.acknowledge(next.next()!, {})).toBe(false)
    expect(next.next()).toEqual({ web_navigation: nav, ledger_icons: { x: null, y: 'vip' } })
    expect(new NavigationSync('bob').next()).toBeNull()
    expect(next.acknowledge(next.next()!, { ...next.next(), web_navigation_version: 1, ledger_icons_version: 3 })).toBe(true)
    next.persist()
    expect(storage.has(next.pendingKey)).toBe(false)
  })

  it('延迟的回包不会撤回新编辑或覆盖另一设备的新图标', () => {
    const sync = new NavigationSync('alice')
    sync.receive(null)
    sync.edit({ ledger_icons: { a: 'vip', b: 'gift' } })
    const first = sync.next()!
    sync.edit({ ledger_icons: { a: null } })
    sync.receive({ ledger_icons_version: 4, ledger_icons: { a: 'vip', b: 'emoji:🐝' } })
    expect(sync.acknowledge(first, { ...first, ledger_icons_version: 3 })).toBe(true)
    expect([...sync.view.icons]).toEqual([['b', 'emoji:🐝']])
    expect(sync.next()).toEqual({ ledger_icons: { a: null } })
    sync.receive({ ledger_icons_version: 2, ledger_icons: { a: 'gift', b: 'vip' } })
    expect(sync.view.icons.get('b')).toBe('emoji:🐝')
  })
})
