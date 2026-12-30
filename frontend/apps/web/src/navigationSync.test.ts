import { patchProfileMe } from '@beecount/api-client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NavigationSync, resolveActiveLedger, serializeItems, startupDefaultLedger } from './lib/navigationSync'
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

describe('个人默认账本', () => {
  const home = { default_ledger_id: 'home', default_ledger_id_version: 1 }
  const trip = { default_ledger_id: 'trip', default_ledger_id_version: 2 }
  const reset = { default_ledger_id: null, default_ledger_id_version: 3 }

  it('离线设置和取消在重启后优先于缓存，旧服务器忽略字段时保留待同步操作', () => {
    const sync = new NavigationSync('alice')
    sync.receive(home)
    sync.edit({ default_ledger_id: 'trip' })
    sync.persist()
    expect(startupDefaultLedger('alice', home)).toBe('trip')
    expect(startupDefaultLedger('bob')).toBeNull()
    const next = new NavigationSync('alice')
    expect(next.next()).toEqual({ default_ledger_id: 'trip' })
    expect(next.acknowledge(next.next()!, {})).toBe(false)
    expect(next.acknowledge(next.next()!, trip)).toBe(true)
    next.persist()
    expect(startupDefaultLedger('alice', home)).toBe('trip')
    expect(startupDefaultLedger('alice', reset)).toBeNull()
    next.edit({ default_ledger_id: null })
    next.persist()
    expect(startupDefaultLedger('alice', trip)).toBeNull()
    const reopened = new NavigationSync('alice')
    expect(reopened.view.defaultLedgerId).toBeNull()
    expect(reopened.next()).toEqual({ default_ledger_id: null })
    expect(reopened.acknowledge(reopened.next()!, { default_ledger_id_version: 3 })).toBe(false)
    expect(reopened.acknowledge(reopened.next()!, reset)).toBe(true)
    reopened.persist()
    expect(new NavigationSync('alice').next()).toBeNull()
    expect(startupDefaultLedger('alice', trip)).toBeNull()
  })

  it('同账号的延迟回包不覆盖新草稿和其他设备的新版本', () => {
    const sync = new NavigationSync('alice')
    sync.edit({ default_ledger_id: 'home' })
    const sent = sync.next()!
    sync.edit({ default_ledger_id: 'trip' })
    expect(sync.acknowledge(sent, home)).toBe(true)
    expect(sync.view.defaultLedgerId).toBe('trip')
    sync.receive(reset)
    expect(sync.acknowledge(sync.next()!, trip)).toBe(true)
    expect(sync.view.defaultLedgerId).toBeNull()
    expect(sync.next()).toBeNull()
    sync.receive(home)
    expect(sync.view.defaultLedgerId).toBeNull()
    sync.edit({ ledger_icons: { home: 'gift' } })
    expect(sync.next()).toEqual({ ledger_icons: { home: 'gift' } })
  })

  it('同一浏览器的其他标签页可立即读取已确认版本，旧服务不阻塞图标更新', () => {
    const first = new NavigationSync('alice')
    const second = new NavigationSync('alice')
    first.receive(home)
    first.edit({ default_ledger_id: 'trip' })
    first.persist()
    second.loadPending()
    expect(second.view.defaultLedgerId).toBe('trip')
    second.edit({ ledger_icons: { home: 'gift' } })
    expect(second.next(false)).toEqual({ ledger_icons: { home: 'gift' } })
    expect(first.acknowledge(first.next()!, trip)).toBe(true)
    first.persist()
    second.loadPending()
    expect(second.view.defaultLedgerId).toBe('trip')
    expect(second.next()).toBeNull()
  })

  it('外观更新不回写偏好，只有明确的顶层空值才取消默认账本', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({}))
    vi.stubGlobal('fetch', fetch)
    await patchProfileMe('test', {
      default_ledger_id: null, appearance: { ...trip, compact_amount: true },
    })
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
      default_ledger_id: null, appearance: { compact_amount: true },
    })
  })

  it('手动选择和深链接优先，未指定时回退到上次使用的可访问账本', () => {
    const rows = [{ ledger_id: 'admin-only', is_member: false }, { ledger_id: 'home' }, { ledger_id: 'trip' }]
    expect(resolveActiveLedger(rows, 'home', 'trip', 'home')).toBe('home')
    expect(resolveActiveLedger(rows, null, 'trip', 'home')).toBe('trip')
    expect(resolveActiveLedger(rows, '', 'removed', 'trip')).toBe('trip')
    expect(resolveActiveLedger(rows, '', null, 'trip')).toBe('trip')
    expect(resolveActiveLedger(rows, 'removed', 'home', 'removed')).toBe('home')
    expect(resolveActiveLedger(rows, '', 'admin-only', '')).toBe('home')
    expect(resolveActiveLedger([], 'home', 'trip', 'home')).toBe('')
  })
})
