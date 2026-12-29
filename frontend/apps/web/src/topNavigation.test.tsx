import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LocaleProvider, ThemeProvider } from '@beecount/ui'
import { AvatarDropdown } from './components/AvatarDropdown'
import { MobileBottomNav } from './components/MobileBottomNav'
import { dictionaries } from './i18n'
import {
  countFittingLinks, defaultNavigation, loadNavigation, moveNavItem, navigationKey,
} from './lib/topNavigation'

const core = ['overview', 'transactions', 'accounts', 'categories', 'tags']
const destinations = [...core, 'budgets', 'recurring', 'reconciliation', 'ledgers', 'attachments']

function stored(values: Record<string, string>) {
  vi.stubGlobal('window', { localStorage: { getItem: (key: string) => values[key] ?? null } })
}

describe('顶部导航偏好', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('首次使用只展示五个主页面，顺序、隐藏和恢复默认按用户隔离', () => {
    const initial = defaultNavigation()
    expect(initial.map(item => item.key)).toEqual(destinations)
    expect(initial.filter(item => item.visible).map(item => item.key)).toEqual(core)
    const draft = moveNavItem(initial, 'recurring', 0).map(item => ({
      key: item.key,
      visible: item.key === 'recurring' || item.key === 'transactions',
    }))
    stored({
      [navigationKey('u1')]: JSON.stringify(draft),
      'tools:pinned:u1': '["budgets"]',
      'tools:pinned:null': '["attachments"]',
    })
    const restored = loadNavigation('u1')
    expect(restored.filter(item => item.visible).map(item => item.key)).toEqual(['recurring', 'transactions'])
    expect(restored.map(item => item.key)).toEqual(draft.map(item => item.key))
    expect(loadNavigation('u2')).toEqual(initial)
    expect(loadNavigation(null)).toEqual(initial)
    expect(defaultNavigation()).toEqual(initial)
  })

  it('可全部收到更多，忽略旧版本字段、重复项、未知和管理路由', () => {
    stored({
      [navigationKey('u')]: JSON.stringify([
        { key: 'admin-users', visible: true }, { key: 'bad', visible: 'yes' }, null,
        ...destinations.map(key => ({ key, visible: false, labelKey: 'untrusted' })),
        { key: 'accounts', visible: true },
      ]),
    })
    const items = loadNavigation('u')
    expect(items.map(item => item.key)).toEqual(destinations)
    expect(items.every(item => !item.visible && item.labelKey !== 'untrusted')).toBe(true)
  })

  it('本地存储不可读或损坏时仍可访问全部页面', () => {
    stored({ [navigationKey('u')]: 'broken', 'tools:pinned:u': 'not json' })
    expect(loadNavigation('u')).toEqual(defaultNavigation())
    vi.stubGlobal('window', { get localStorage() { throw new Error('Storage is unavailable') } })
    expect(loadNavigation('u')).toEqual(defaultNavigation())
  })

  it('上下移动和拖放遵循同一顺序，非法索引不改变结果', () => {
    const items = defaultNavigation()
    const moved = moveNavItem(items, 'overview', 2)
    expect(moved.map(item => item.key).slice(0, 3)).toEqual(['transactions', 'accounts', 'overview'])
    expect(moveNavItem(moved, 'overview', 0)).toEqual(items)
    expect(moveNavItem(items, 'tags', -1)).toBe(items)
    expect(moveNavItem(items, 'admin-users', 1)).toBe(items)
    expect(moveNavItem(items, 'accounts', items.length)).toBe(items)
  })

  it('按实测宽度和间距决定顶部可容纳数量，触屏底栏仍有五个入口', () => {
    expect(countFittingLinks(158, [56, 94, 45], 4)).toBe(2)
    expect(countFittingLinks(157.9, [56, 94, 45], 4)).toBe(1)
    expect(countFittingLinks(36, [56, 94, 45], 4)).toBe(0)
    expect(countFittingLinks(900, [56, 94, 45], 4)).toBe(3)
    expect(countFittingLinks(900, [0, 0, 0], 4)).toBe(0)
    const html = renderToStaticMarkup(<LocaleProvider dictionaries={dictionaries}>
      <MobileBottomNav activeSection="accounts" onNavigate={vi.fn()} />
    </LocaleProvider>)
    expect(html.match(/<button /g)).toHaveLength(5)
    expect(html.match(/aria-current="page"/g)).toHaveLength(1)
    for (const key of core) expect(html).toContain(dictionaries.en['nav.' + key])
  })

  it('头像菜单的日志和管理入口仅管理员可见', () => {
    const render = (admin: boolean) => renderToStaticMarkup(
      <LocaleProvider dictionaries={dictionaries}><ThemeProvider>
        <AvatarDropdown profileMe={{ email: 'test@example.test', display_name: null, avatar_url: null, avatar_version: null }}
          currentSection="overview" avatarMenuItems={[]} isAdminUser={admin} onNavigate={vi.fn()}
          onOpenAbout={vi.fn()} onOpenLogs={vi.fn()} onLogout={vi.fn()} />
      </ThemeProvider></LocaleProvider>,
    )
    const admin = render(true)
    const user = render(false)
    for (const key of ['logs.open', 'nav.users', 'nav.backup', 'nav.dataCleanup']) {
      expect(admin).toContain(dictionaries.en[key])
      expect(user).not.toContain(dictionaries.en[key])
    }
  })
})
