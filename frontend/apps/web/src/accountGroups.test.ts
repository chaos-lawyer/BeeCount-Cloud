import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  patchAccountGroups, patchProfileMe, type AccountGroups, type ReadAccount
} from '@beecount/api-client'
import {
  AccountIcon, AccountGroupIcon, accountDefaults, accountEmoji, accountGroupId, buildAccountSections,
  isValidAccountIcon, switchAccountFormType, thumbnailFromFile
} from '@beecount/web-features'
import {
  assignAccountGroup, canAssignAccountGroup, emptyAccountGroups, isDuplicateGroupName, removeAccountGroup, reorderVisible, saveAccountGroup,
  setDefaultGroupRemoved, setSystemGroupIcon
} from './lib/accountGroups'

const layout: AccountGroups = {
  version: 4,
  default_icons: { daily: 'vip' },
  groups: [
    { id: 'out', name: 'Trips', icon: 'emoji:🚆', account_ids: ['a', 'b', 'c', 'd', 'h'] },
    { id: 'empty', name: 'Later', icon: null, account_ids: ['not-yet-synced'] }
  ]
}

function account(id: string, currency: string, initial_balance: number, opts: Partial<ReadAccount> = {}): ReadAccount {
  return { id, name: 'Wallet', account_type: 'cash', currency, initial_balance, last_change_id: 1, ...opts }
}
const rows = [
  account('a', 'CNY', 500, { name: 'Renamed' }),
  account('b', 'USD', 50),
  account('c', 'USD', -30, { account_type: 'credit_card' }),
  account('d', 'USD', 200, { exclude_from_total: true }),
  account('h', 'CNY', 1000, { hidden: true }),
  account('e', 'CNY', 2)
]
const t = (key: string) => key

afterEach(() => vi.unstubAllGlobals())

describe('account form group choice', () => {
  const choice = { from: null, to: 'empty' }

  it('follows the current membership until explicitly changed, independently of the account type', () => {
    expect(accountDefaults().groupChange).toBeUndefined()
    expect(accountGroupId(layout, null)).toBeNull()
    expect(accountGroupId(layout, 'h')).toBe('out')
    const form = switchAccountFormType({ ...accountDefaults(), groupChange: choice }, 'credit_card')
    expect(form.groupChange).toEqual(choice)
    expect(form.account_type).toBe('credit_card')
    expect(accountDefaults().groupChange).toBeUndefined()
  })

  it('assigns the created ID to an empty group and preserves all other members and sort settings', async () => {
    const base: AccountGroups = {
      ...layout, group_order: ['empty', 'out'], account_order: ['h', 'a'], removed_defaults: ['daily'],
      groups: [layout.groups[0], { ...layout.groups[1], account_ids: [] }]
    }
    const fetch = vi.fn(async (_url, init) => Response.json({
      appearance: { account_groups: { ...JSON.parse(init.body).account_groups, version: 5 } }
    }))
    vi.stubGlobal('fetch', fetch)
    const assigned = await assignAccountGroup('token', base, 'new-id', choice)
    const updated = assigned?.appearance?.account_groups
    expect(updated).toEqual({ ...base, version: 5, groups: [base.groups[0], { ...base.groups[1], account_ids: ['new-id'] }] })
    expect(base.groups[1].account_ids).toEqual([])
    const sections = buildAccountSections([account('new-id', 'CNY', -33, { account_type: 'credit_card' })], updated, t)
    expect(sections[0]).toMatchObject({ id: 'empty', subtotals: [{ currency: 'CNY', value: -33 }] })
  })

  it('moves a single account or restores automatic grouping without disturbing unsynced accounts', async () => {
    const fetch = vi.fn(async (_url, init) => Response.json({
      appearance: { account_groups: { ...JSON.parse(init.body).account_groups, version: 5 } }
    }))
    vi.stubGlobal('fetch', fetch)
    for (const to of ['empty', null]) {
      const result = await assignAccountGroup('token', layout, 'c', { from: 'out', to })
      const updated = result!.appearance!.account_groups!
      expect(updated.groups[0].account_ids).toEqual(['a', 'b', 'd', 'h'])
      expect(updated.groups[1].account_ids).toEqual(to ? ['not-yet-synced', 'c'] : ['not-yet-synced'])
      expect(buildAccountSections([rows[2]], updated, t)[0].id).toBe(to ?? 'liability')
    }
  })

  it('retries only the group update once on an unrelated concurrent edit', async () => {
    const latest = { ...layout, version: 5, account_order: ['b', 'a'] }
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ detail: 'ACCOUNT_GROUPS_CHANGED' }, { status: 409 }))
      .mockResolvedValueOnce(Response.json({ appearance: { account_groups: latest } }))
      .mockResolvedValueOnce(Response.json({ appearance: { account_groups: { ...latest, version: 6 } } }))
    vi.stubGlobal('fetch', fetch)
    await assignAccountGroup('token', layout, 'new-id', choice)
    expect(fetch.mock.calls.map(([, init]) => init.method ?? 'GET')).toEqual(['PATCH', 'GET', 'PATCH'])
    expect(JSON.parse(fetch.mock.calls[2][1].body).account_groups).toMatchObject({ version: 5, account_order: ['b', 'a'] })
  })

  it('does not recreate a deleted group or overwrite a simultaneous move on another device', async () => {
    const move = { from: 'out', to: 'empty' }
    for (const newer of [removeAccountGroup(layout, 'empty'), removeAccountGroup(layout, 'out')]) {
      expect(canAssignAccountGroup(newer, 'a', move)).toBe(false)
      const fetch = vi.fn()
        .mockResolvedValueOnce(Response.json({ detail: 'ACCOUNT_GROUPS_CHANGED' }, { status: 409 }))
        .mockResolvedValueOnce(Response.json({ appearance: { account_groups: { ...newer, version: 5 } } }))
      vi.stubGlobal('fetch', fetch)
      expect(await assignAccountGroup('token', layout, 'a', move)).toBeNull()
      expect(fetch).toHaveBeenCalledTimes(2)
    }
  })
})

describe('account display groups', () => {
  it('keeps historical custom ID ungrouped separate from the fallback section', () => {
    const groups = [{ ...layout.groups[0], id: 'ungrouped' }]
    const sections = buildAccountSections(rows, {
      ...layout, groups, removed_defaults: ['daily'], group_order: ['@ungrouped', 'ungrouped']
    }, t)
    expect(sections.map((g) => g.id)).toEqual(['@ungrouped', 'ungrouped'])
    expect(sections[0].rows.map((r) => r.id)).toEqual(['e'])
    expect(sections[1].name).toBe('Trips')
  })

  it('can position empty custom and default groups before they gain accounts', () => {
    const settings: AccountGroups = { ...layout, removed_defaults: ['daily'], group_order: ['empty', 'investment', 'out'] }
    const list = buildAccountSections([], settings, t, { includeEmpty: true })
    expect(list.map((g) => g.id)).toEqual(['empty', 'investment', 'out', 'liability', 'fixed_receivable'])
    expect(buildAccountSections([], settings, t)).toEqual([])
    const populated = buildAccountSections([...rows, account('not-yet-synced', 'CNY', 250)], settings, t)
    expect(populated.map((g) => g.id)).toEqual(['empty', 'out', '@ungrouped'])
  })

  it('uses stable IDs, keeps hidden rows separate and preserves type, currency and excluded subtotals', () => {
    const sections = buildAccountSections(rows, layout, t)
    expect(sections.map((s) => s.id)).toEqual(['out', 'daily'])
    expect(sections[0]).toMatchObject({ name: 'Trips', icon: 'emoji:🚆' })
    expect(sections[1].icon).toBe('vip')
    expect(sections[0].rows.map((row) => row.id)).toEqual(['a', 'b', 'd', 'c'])
    expect(sections[0].rows[3]).toBe(rows[2])
    expect(sections[0].subtotals).toEqual([{ currency: 'CNY', value: 500 }, { currency: 'USD', value: 20 }])
    expect(sections[1].rows.map((row) => row.id)).toEqual(['e'])
  })

  it('retains the default type/name order for unranked rows and signed net amounts for each currency', () => {
    const unranked = [
      account('u', 'CNY', 5, { account_type: 'unknown' }),
      account('x', 'usd', 5, { account_type: 'loan' }),
      account('y', 'USD', -10, { account_type: 'credit_card' }),
      account('z', 'CNY', 3, { name: 'Z' }),
      { ...account('a', 'cny', 15, { name: 'A' }), balance: -48 }
    ]
    const [daily, credit] = buildAccountSections(unranked, undefined, t)
    expect(daily.rows.map((row) => row.id)).toEqual(['a', 'z', 'u'])
    expect(daily.subtotals).toEqual([{ currency: 'CNY', value: -40 }])
    expect(credit.rows.map((row) => row.id)).toEqual(['y', 'x'])
    expect(credit.subtotals).toEqual([{ currency: 'USD', value: -5 }])
  })

  it('orders sections and accounts across types by stable IDs, appending new rows and skipping empty groups', () => {
    const ordered: AccountGroups = {
      ...layout, group_order: ['empty', 'daily', 'out'], account_order: ['h', 'c', 'b', 'e', 'missing']
    }
    const groups = buildAccountSections(rows, ordered, t)
    expect(groups.map((section) => section.id)).toEqual(['daily', 'out'])
    expect(groups[1].rows.map((row) => row.id)).toEqual(['c', 'b', 'a', 'd'])
    const edited = saveAccountGroup(ordered, { ...layout.groups[0], name: 'Renamed', account_ids: ['b', 'd'] })
    expect(edited.account_order).toEqual(ordered.account_order)
    expect(edited.group_order).toEqual(ordered.group_order)
    expect(removeAccountGroup(edited, 'out').group_order).toEqual(['empty', 'daily'])
  })

  it('moves visible IDs only, retaining hidden, pending and unrelated positions in the global order', () => {
    const order = ['future', 'a', 'h', 'e', 'b']
    const next = reorderVisible(order, ['a', 'b', 'd', 'c'], 3, 0)
    expect(next).toEqual(['future', 'c', 'h', 'e', 'a', 'b', 'd'])
    expect(order).toEqual(['future', 'a', 'h', 'e', 'b'])
    expect(reorderVisible(next, ['c', 'a', 'b', 'd'], 0, 2))
      .toEqual(['future', 'a', 'h', 'e', 'b', 'c', 'd'])
    expect(reorderVisible(undefined, ['daily', 'out'], 0, 1)).toEqual(['out', 'daily'])
  })

  it('reserves an unranked hidden account’s slot on the first reorder and keeps it after restoring', () => {
    const accounts = [
      account('b', 'CNY', 5, { name: 'Charlie' }),
      account('h', 'CNY', 100, { name: 'Bravo', hidden: true }),
      account('a', 'CNY', 10, { name: 'Alpha' }),
      account('other', 'USD', 50, { hidden: true })
    ]
    const [section] = buildAccountSections(accounts, layout, t, { includeEmpty: true, includeHiddenSlots: true })
    expect(section.accountSlots).toEqual(['a', 'h', 'b'])
    expect(section.subtotals).toEqual([{ currency: 'CNY', value: 15 }])
    const visible = section.rows.map((row) => row.id)
    expect(visible).toEqual(['a', 'b'])
    const order = reorderVisible(undefined, visible, 0, 1, section.accountSlots)
    expect(order).toEqual(['b', 'h', 'a'])
    const restored = accounts.map((row) => row.id === 'h' ? { ...row, hidden: false } : row)
    const [after] = buildAccountSections(restored, { ...layout, account_order: order }, t)
    expect(after.rows.map((row) => row.id)).toEqual(order)
    expect(reorderVisible(['other', 'a'], visible, 1, 0, section.accountSlots)).toEqual(['other', 'b', 'h', 'a'])
  })

  it('retains accounts and custom assignments after deleting defaults, and restores the original group icon', () => {
    const ordered: AccountGroups = { ...layout, group_order: ['daily', 'out'], account_order: ['c', 'e'] }
    const removed = setDefaultGroupRemoved(ordered, 'daily', true)
    expect(removed).toMatchObject({ version: 4, removed_defaults: ['daily'], group_order: ['out'] })
    const sections = buildAccountSections(rows, removed, t)
    expect(sections.map((section) => section.id)).toEqual(['out', '@ungrouped'])
    expect(sections[1].rows.map((row) => row.id)).toEqual(['e'])
    const custom = saveAccountGroup(removed, { ...layout.groups[1], account_ids: ['e'] })
    expect(buildAccountSections(rows, custom, t).map((section) => section.id)).toEqual(['out', 'empty'])
    const restored = setDefaultGroupRemoved(custom, 'daily', false)
    expect(buildAccountSections(rows, restored, t).map((section) => section.id)).toEqual(['out', 'empty'])
    expect(buildAccountSections(rows, removeAccountGroup(restored, 'empty'), t)[1]).toMatchObject({
      id: 'daily', icon: 'vip', rows: [rows[5]]
    })
    const allRemoved = setDefaultGroupRemoved(removeAccountGroup(removed, 'out'), 'liability', true)
    const ungrouped = buildAccountSections(rows, allRemoved, t)
    expect(ungrouped).toHaveLength(1)
    expect(ungrouped[0].rows.map((row) => row.id)).toEqual(['c', 'e', 'a', 'b', 'd'])
    expect(buildAccountSections([rows[4]], allRemoved, t)).toEqual([])
  })

  it('prevents duplicate names without locking legacy groups that match a preset', () => {
    const reserved = ['Daily', 'Ungrouped']
    const legacy = { ...layout.groups[0], name: 'Daily' }
    const base = { ...layout, groups: [legacy, layout.groups[1]] }
    expect(isDuplicateGroupName(base, { ...legacy, id: 'new', name: ' daily ' }, reserved)).toBe(true)
    expect(isDuplicateGroupName(base, { ...legacy, name: 'Ungrouped' }, reserved)).toBe(true)
    expect(isDuplicateGroupName(base, { ...legacy, name: 'LATER' }, reserved)).toBe(true)
    expect(isDuplicateGroupName(base, { ...legacy, account_ids: [] }, reserved)).toBe(false)
    expect(isDuplicateGroupName(base, { ...legacy, name: 'Trip' }, reserved)).toBe(false)
    expect(removeAccountGroup(base, legacy.id).groups).toEqual([layout.groups[1]])
  })

  it('moves only the selected accounts, preserves unknown IDs and releases deleted memberships', () => {
    const updated = saveAccountGroup(layout, {
      id: 'food', name: ' Lunch ', icon: 'meal', account_ids: ['a', 'c', 'h']
    })
    expect(updated.groups[0].account_ids).toEqual(['b', 'd'])
    expect(updated.groups[1]).toEqual(layout.groups[1])
    expect(updated.groups[2].name).toBe('Lunch')
    expect(layout.groups[0].account_ids).toHaveLength(5)
    const cleared = saveAccountGroup(updated, { ...updated.groups[2], name: 'Meals', account_ids: [] })
    expect(cleared.groups).toHaveLength(3)
    const removed = removeAccountGroup(updated, 'food')
    expect(buildAccountSections(rows, removed, t)).toEqual(buildAccountSections(rows, cleared, t))
    expect(buildAccountSections(rows, removed, t).map((s) => s.id)).toEqual(['out', 'daily', 'liability'])
  })

  it('sets and resets individual preset icons without changing group definitions or versions', () => {
    const next = setSystemGroupIcon(layout, 'investment', 'gift')
    expect(next.default_icons).toEqual({ daily: 'vip', investment: 'gift' })
    expect(setSystemGroupIcon(next, 'investment', null)).toEqual(layout)
  })

  it('sends only a versioned top-level field and ignores profile responses with no updated revision', async () => {
    const ordered: AccountGroups = {
      ...layout, group_order: ['out', '@ungrouped'], account_order: ['c', 'b'], removed_defaults: ['daily']
    }
    const profile = { appearance: { account_groups: { ...ordered, version: 5 } } }
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json(profile))
      .mockResolvedValueOnce(Response.json({ appearance: {} }))
      .mockResolvedValueOnce(Response.json({ appearance: { account_groups: layout } }))
      .mockResolvedValueOnce(Response.json({ detail: 'ACCOUNT_GROUPS_CHANGED' }, { status: 409 }))
    vi.stubGlobal('fetch', fetch)
    expect(await patchAccountGroups('test', ordered)).toMatchObject(profile)
    const [url, init] = fetch.mock.calls[0]
    expect(url).toMatch(/profile\/me$/)
    expect(init.method).toBe('PATCH')
    expect(JSON.parse(init.body)).toEqual({ account_groups: ordered })
    expect(await patchAccountGroups('test', emptyAccountGroups)).toBeNull()
    expect(await patchAccountGroups('test', layout)).toBeNull()
    await expect(patchAccountGroups('test', layout)).rejects.toMatchObject({ status: 409 })
  })

  it('does not resend old group images during appearance changes', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json({}))
    vi.stubGlobal('fetch', fetch)
    await patchProfileMe('test', { appearance: { ...{ account_groups: layout }, compact_amount: true } })
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ appearance: { compact_amount: true } })
  })
})

const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAq0lEQVR4nOXOIQEAAAgDsPePQjgqnBgTiPkls32NBzQe0HhA4wGNBzQe0HhA4wGNBzQe0HhA4wGNBzQe0HhA4wGNBzQe0HhA4wGNBzQe0HhA4wGNBzQe0HhA4wGNBzQe0HhA4wGNBzQe0HhA4wGNBzQe0HhA4wGNBzQe0HhA4wGNBzQe0HhA4wGNBzQe0HhA4wGNBzQe0HhA4wGNBzQe0HgAOzr+cmgyrMR/AAAAAElFTkSuQmCC'

describe('personal account and group icons', () => {
  it.each(['🍜', '🇨🇳', '👩🏽‍💻', '👨‍👩‍👧‍👦', '1️⃣'])('renders one %s grapheme with no stored prefix', (emoji) => {
    const icon = 'emoji:' + emoji
    expect(accountEmoji(icon)).toBe(emoji)
    const html = renderToStaticMarkup(createElement(AccountGroupIcon, { icon }))
    expect(html).toContain(emoji)
    expect(html).not.toContain('emoji:')
    expect(html).not.toContain('border-radius')
  })

  it.each(['emoji:', 'emoji:🍜🍜', 'emoji:s', 'emoji:1', 'emoji:' + '👩‍'.repeat(9) + '👦',
    'https://example.org/icon.png', 'data:image/svg+xml;base64,PHN2Zy8+', 'data:image/png;base64,PHN2Zy8+',
    png + 'A'.repeat(32768)])('rejects invalid icon %# without passing its value to img', (icon) => {
    expect(isValidAccountIcon(icon)).toBe(false)
    const html = renderToStaticMarkup(createElement(AccountIcon, { type: 'cash', brandIcon: icon }))
    expect(html).toContain('/icons/account/cash.svg')
    expect(html).not.toContain(icon)
  })

  it('uses custom PNG before automatic brand matching and restores matching when cleared', () => {
    const props = { type: 'bank_card', name: '建行' }
    expect(renderToStaticMarkup(createElement(AccountIcon, { ...props, brandIcon: png }))).toContain(png)
    expect(renderToStaticMarkup(createElement(AccountGroupIcon, { icon: png }))).toContain(png)
    expect(renderToStaticMarkup(createElement(AccountIcon, { type: 'cash', name: '充值卡', brandIcon: png })))
      .not.toContain('border-radius')
    expect(renderToStaticMarkup(createElement(AccountIcon, props))).toContain('/brands/ccb.webp')
  })

  it('rejects oversized or disguised SVG files before decoding and fits a landscape bitmap with clear margins', async () => {
    const bitmap = { width: 120, height: 60, close: vi.fn() }
    const decode = vi.fn().mockResolvedValue(bitmap)
    const drawImage = vi.fn()
    const canvas = { width: 0, height: 0, getContext: () => ({ drawImage }), toDataURL: () => png }
    vi.stubGlobal('createImageBitmap', decode)
    vi.stubGlobal('document', { createElement: () => canvas })
    await expect(thumbnailFromFile({ size: 5 * 1024 * 1024 + 1 } as File)).rejects.toThrow()
    await expect(thumbnailFromFile(new Blob(['<svg/>'], { type: 'image/png' }) as File)).rejects.toThrow()
    expect(decode).not.toHaveBeenCalled()
    const file = new Blob(['RIFF____WEBP'], { type: 'image/webp' }) as File
    expect(await thumbnailFromFile(file)).toBe(png)
    expect(canvas).toMatchObject({ width: 64, height: 64 })
    expect(drawImage).toHaveBeenCalledWith(bitmap, 0, 16, 64, 32)
    expect(bitmap.close).toHaveBeenCalledOnce()
  })
})
