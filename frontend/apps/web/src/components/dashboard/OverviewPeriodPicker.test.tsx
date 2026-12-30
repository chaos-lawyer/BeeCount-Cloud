import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { LocaleProvider } from '@beecount/ui'
import { dictionaries } from '../../i18n'
import { adjacentOverviewPeriod, OverviewPeriodPicker } from './OverviewPeriodPicker'

describe('收支概览周期', () => {
  it('按账期标签跨年，不受本机当前月份和时区影响', () => {
    expect(adjacentOverviewPeriod('month', '2024-01', '2025-02', -1)).toBe('2023-12')
    expect(adjacentOverviewPeriod('month', '2023-12', '2025-02', 1)).toBe('2024-01')
    expect(adjacentOverviewPeriod('month', '2024-02', '2025-02', 1)).toBe('2024-03')
    expect(adjacentOverviewPeriod('month', '2000-01', '2025-02', -1)).toBe('2000-01')
    expect(adjacentOverviewPeriod('month', '2025-02', '2025-02', 1)).toBe('2025-02')
  })

  it('切换年份保留原有月，进入最近年度时不超过最新账期', () => {
    expect(adjacentOverviewPeriod('year', '2024-09', '2025-02', -1)).toBe('2023-09')
    expect(adjacentOverviewPeriod('year', '2024-09', '2025-02', 1)).toBe('2025-02')
    expect(adjacentOverviewPeriod('year', '2024-01', '2025-02', 1)).toBe('2025-01')
    expect(adjacentOverviewPeriod('year', '2025-01', '2025-02', 1)).toBe('2025-01')
    expect(adjacentOverviewPeriod('year', '2000-11', '2025-02', -1)).toBe('2000-11')
  })

  const render = (scope: 'month' | 'year' | 'all', period: string) =>
    renderToStaticMarkup(<LocaleProvider dictionaries={dictionaries}>
      <OverviewPeriodPicker scope={scope} period={period} latest="2025-02" onChange={vi.fn()} />
    </LocaleProvider>)

  it('只有历史期显示回到本期，首尾期禁用对应方向', () => {
    const first = render('month', '2000-01')
    const latest = render('month', '2025-02')
    const historical = render('year', '2023-02')
    expect(first).toMatch(/<button [^>]*disabled=""[^>]*aria-label="Previous month"/)
    expect(latest).toMatch(/<button [^>]*disabled=""[^>]*aria-label="Next month"/)
    expect(latest).toContain('aria-keyshortcuts="ArrowLeft ArrowRight"')
    expect(latest).toContain('Feb 2025')
    expect(historical).toContain('2023')
    expect(historical).not.toContain('Feb 2023')
    expect(historical.match(/<button /g)).toHaveLength(7)
    expect(latest.match(/<button /g)).toHaveLength(6)
    expect(render('year', '2025-01').match(/<button /g)).toHaveLength(6)
  })

  it('汇总模式保留原有账期，隐藏日期与翻页控件', () => {
    const html = render('all', '2023-02')
    expect(html.match(/<button /g)).toHaveLength(3)
    expect(html).toContain('aria-pressed="true" data-testid="overview-scope-all"')
    expect(html).not.toContain('overview-period-picker')
    expect(adjacentOverviewPeriod('all', '2023-02', '2025-02', 1)).toBe('2023-02')
  })
})
