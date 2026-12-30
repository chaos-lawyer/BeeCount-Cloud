import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { LocaleProvider } from '@beecount/ui'
import { dictionaries } from '../../i18n'
import { CategoryChanges } from './CategoryChanges'
import { HomeMonthCategoryDonut } from './HomeMonthCategoryDonut'
import { cumulativeTrend, periodSeries } from './HomeTrend'
import { MonthlyTrendBars } from './MonthlyTrendBars'
import { TopCategoriesList } from './TopCategoriesList'

const now = new Date(2026, 0, 14)
const entry = (bucket: string, expense: number, income = 0) => ({ bucket, expense, income, balance: income - expense })
const rank = (category_name: string, total: number) => ({ category_name, total, tx_count: 1 })

function render(content: ReactNode) {
  return renderToStaticMarkup(<LocaleProvider dictionaries={dictionaries}>{content}</LocaleProvider>)
}

describe('所选账期的趋势和分类', () => {
  it('补齐历史闰月的每一天，忽略切换期间的其他月份数据', () => {
    const rows = [entry('2024-02-29', 11), entry('2024-02-01', 4)]
    const days = periodSeries(rows, 'month', 1, '2024-02', now)
    expect(days).toHaveLength(29)
    expect(days[0]).toEqual(rows[1])
    expect(days[27]).toEqual(entry('2024-02-28', 0))
    expect(days[28]).toEqual(rows[0])
    expect(periodSeries(rows, 'month', 1, '2024-03', now)).toEqual([])
  })

  it('跨年账期按起始日与实际的上期对齐，不截断 31 天的柱图', () => {
    const rows = [entry('2024-12-25', 10), entry('2025-01-24', 8)]
    const previous = [entry('2024-11-25', 3)]
    const trend = cumulativeTrend(rows, 'expense', 'month', 25, previous, now, '2024-12')
    const bars = periodSeries(rows, 'month', 25, '2024-12', now)
    expect(bars).toHaveLength(31)
    expect(trend.map(row => row.bucket)).toEqual(bars.map(row => row.bucket))
    expect(trend[0]).toEqual({ bucket: '2024-12-25', total: 10, before: 3 })
    expect(trend[30]).toEqual({ bucket: '2025-01-24', total: 18, before: undefined })
  })

  it('按账期年而非自然日补齐月份，并剔除其他年份', () => {
    const rows = [entry('2025-01', 11), entry('2024-12', 2)]
    const year = periodSeries(rows, 'year', 25, '2025-05', now)
    expect(year).toHaveLength(12)
    expect(year[0]).toEqual(rows[0])
    expect(year[11]).toEqual(entry('2025-12', 0))
    expect(periodSeries(rows, 'year', 25, '2026-01', now)).toEqual([])
    const april = new Date(2025, 3, 24)
    expect(periodSeries(rows, 'year', 25, '2025-01', april)).toHaveLength(3)
    expect(periodSeries(rows, 'year', 1, '2025-01', april)).toHaveLength(4)
  })

  it('汇总视图按年合并所有账期月，收支和累计结余精确到分', () => {
    const rows = [entry('2025-02', 0.1), entry('2024-12', 1, 1.2), entry('2025-01', 0.2, 1)]
    const years = periodSeries(rows, 'all', 1)
    expect(years).toEqual([
      { bucket: '2024', expense: 1, income: 1.2, balance: 0.2 },
      { bucket: '2025', expense: 0.3, income: 1, balance: 0.7 },
    ])
    expect(cumulativeTrend(rows, 'balance', 'all', 1).map(row => row.total)).toEqual([0.2, 0.9])
    const history = Array.from({ length: 15 }, (_, i) => entry(String(2010 + i) + '-07', 1))
    expect(periodSeries(history, 'all', 1)).toHaveLength(15)
  })

  it('根据所选范围显示标题，历史分类环比使用传入的上月数据', () => {
    expect(render(<MonthlyTrendBars data={[]} scope="month" />)).toContain('Daily income and expenses')
    expect(render(<MonthlyTrendBars data={[]} scope="all" />)).toContain('Annual income and expenses')
    const html = render(<CategoryChanges currency="USD" day={25} period="2024-01"
      rows={[rank('Travel', 10)]} previous={[rank('Travel', 3)]} onSelect={() => {}} />)
    expect(html).toContain('2023-12')
    expect(html).toContain('7.00')
  })

  it('分类环图保留真实分类数，低于一个货币单位的支出也有准确占比', () => {
    const ranks = Array.from({ length: 8 }, (_, i) => rank(String(i), 0.1))
    const donut = render(<HomeMonthCategoryDonut ranks={ranks} title="2024" />)
    expect(donut).toContain('2024')
    expect(donut).toContain('8 categories')
    expect(render(<HomeMonthCategoryDonut ranks={[]} />)).toContain('No expense data')
    expect(render(<TopCategoriesList ranks={ranks.slice(0, 2)} />)).toContain('50%')
  })
})
