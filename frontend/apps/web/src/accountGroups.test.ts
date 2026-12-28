import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  patchAccountGroups, patchProfileMe, type AccountGroups, type ReadAccount
} from '@beecount/api-client'
import {
  AccountIcon, AccountGroupIcon, accountEmoji, buildAccountSections, isValidAccountIcon, thumbnailFromFile
} from '@beecount/web-features'
import {
  emptyAccountGroups, removeAccountGroup, saveAccountGroup, setSystemGroupIcon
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

describe('account display groups', () => {
  it('uses stable IDs, keeps hidden rows separate and preserves type, currency and excluded subtotals', () => {
    const sections = buildAccountSections(rows, layout, t)
    expect(sections.map((s) => s.id)).toEqual(['out', 'daily'])
    expect(sections[0]).toMatchObject({ name: 'Trips', icon: 'emoji:🚆' })
    expect(sections[1].icon).toBe('vip')
    const [cash, credit] = sections[0].groups
    expect(cash.rows.map((row) => row.id)).toEqual(['a', 'b', 'd'])
    expect(cash.subtotals).toEqual([{ currency: 'CNY', value: 500 }, { currency: 'USD', value: 50 }])
    expect(credit.isLiability).toBe(true)
    expect(credit.subtotals).toEqual([{ currency: 'USD', value: -30 }])
    expect(sections[1].groups[0].rows.map((row) => row.id)).toEqual(['e'])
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
    const profile = { appearance: { account_groups: { ...layout, version: 5 } } }
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json(profile))
      .mockResolvedValueOnce(Response.json({ appearance: {} }))
      .mockResolvedValueOnce(Response.json({ appearance: { account_groups: layout } }))
      .mockResolvedValueOnce(Response.json({ detail: 'ACCOUNT_GROUPS_CHANGED' }, { status: 409 }))
    vi.stubGlobal('fetch', fetch)
    expect(await patchAccountGroups('test', layout)).toMatchObject(profile)
    const [url, init] = fetch.mock.calls[0]
    expect(url).toMatch(/profile\/me$/)
    expect(init.method).toBe('PATCH')
    expect(JSON.parse(init.body)).toEqual({ account_groups: layout })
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
