import { afterEach, describe, expect, it, vi } from 'vitest'
import { overviewRange, readDefaultScope } from './useOverviewPeriod'

describe('收支概览的默认视图和账期', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('仅识别当前用户、当前账本主动保存的年视图，存储异常回退月视图', () => {
    const saved = new Map([['u:ledger', 'year'], ['u:other', 'all']])
    vi.stubGlobal('localStorage', {getItem: (key: string) => saved.get(key)})
    expect(readDefaultScope('u:ledger')).toBe('year')
    expect(readDefaultScope('u:other')).toBe('month')
    expect(readDefaultScope('other:ledger')).toBe('month')
    vi.stubGlobal('localStorage', {getItem: () => { throw new Error('disabled') }})
    expect(readDefaultScope('u:ledger')).toBe('month')
  })

  it('历史月按完整账期计算日均，跨年时提取对应上期', () => {
    const now = new Date(2026, 2, 1)
    expect(overviewRange('month', '2024-02', 1, now)).toMatchObject({
      current: false, query: '2024-02', days: 29, previous: '2024-01',
    })
    expect(overviewRange('month', '2025-01', 25, now)).toMatchObject({
      previous: '2024-12', days: 31, caption: '2025/01/25 – 2025/02/24',
    })
    expect(overviewRange('month', '2000-01', 1, now).previous).toBeUndefined()
  })

  it('自定义起始日跨年时，当前月份和年度都只计算到今天', () => {
    const now = new Date(2026, 0, 3, 23, 30)
    expect(overviewRange('month', '2025-12', 25, now)).toMatchObject({
      current: true, days: 10, caption: '2025/12/25 – 2026/01/24',
    })
    expect(overviewRange('year', '2025-02', 25, now)).toMatchObject({
      current: true, query: '2025', days: 344, caption: '2025/01/25 – 2026/01/24',
    })
    expect(overviewRange('year', '2024-02', 25, now)).toMatchObject({
      current: false, query: '2024', days: 366,
    })
    expect(overviewRange('all', '2024-02', 25, now)).toEqual({current: true})
  })
})
