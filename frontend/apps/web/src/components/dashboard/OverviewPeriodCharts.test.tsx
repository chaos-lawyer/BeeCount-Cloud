import type { ComponentProps, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { LocaleProvider } from '@beecount/ui'
import { dictionaries } from '../../i18n'
import { CategoryChanges } from './CategoryChanges'
import { HomeHabitStats } from './HomeHabitStats'
import { HomeHero } from './HomeHero'
import { HomeMonthCategoryDonut } from './HomeMonthCategoryDonut'
import { HomeTopTags } from './HomeTopTags'
import { cumulativeTrend, dayAxisTick, HomeTrend, periodSeries } from './HomeTrend'
import { HomeYearHeatmap } from './HomeYearHeatmap'
import { MonthlyTrendBars } from './MonthlyTrendBars'
import { TopCategoriesList } from './TopCategoriesList'

// Static rendering has no layout engine to supply the chart dimensions.
vi.mock('recharts', async importOriginal => {
  const charts = await importOriginal<typeof import('recharts')>()
  return {
    ...charts,
    ResponsiveContainer: (props: ComponentProps<typeof charts.ResponsiveContainer>) =>
      <charts.ResponsiveContainer initialDimension={{ width: 480, height: 240 }} {...props} />,
  }
})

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

  it('日收支图把取整溢出限制在测量框内，窄屏保留 31 天的横向滚动空间', () => {
    const html = render(<MonthlyTrendBars scope="month" period="2024-12" data={[entry('2024-12-31', 1)]} />)
    expect(html).toContain('overflow-x-auto overflow-y-hidden')
    expect(html).toContain('recharts-responsive-container overflow-hidden')
    expect(html).toContain('min-width:378px')
  })

  it('两张日趋势图保留跨年账期内空白日的完整记账日期，月份、年份和只读轴不提供入口', () => {
    const days = periodSeries([entry('2024-12-25', 1)], 'month', 25, '2024-12', now)
    const add = vi.fn()
    for (const compact of [false, true]) {
      const tick = dayAxisTick('month', add, compact)!
      const renderDay = (value: string) => render(<svg>{tick({
        x: 120, y: 180, payload: { value, coordinate: 120, index: 7 },
      })}</svg>)
      const label = renderDay(days[7].bucket)
      expect(label).toContain('<button')
      expect(label).toContain('2025-01-01')
      expect(label).toContain('>01-01<')
      expect(renderDay('2999-01-01')).not.toContain('<button')
    }
    expect(dayAxisTick('month')).toBeUndefined()
    expect(dayAxisTick('year', add)).toBeUndefined()
    expect(dayAxisTick('all', add)).toBeUndefined()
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

describe('收支概览着色', () => {
  const summary = { expense_total: 30, income_total: 80, balance: 50, transaction_count: 3 }
  const props = {
    scope: 'month' as const, period: '2024-02', latest: '2026-01', current: false, elapsed: 10,
    onChange: () => {}, startDay: 1, currency: 'USD', series: [entry('2024-02-14', 30, 80)],
  }

  it('主金额和日均支出使用收支语义色，结余保持中性，隐藏时不泄露收入是否为零', () => {
    const hero = render(<HomeHero {...props} summary={summary} />)
    expect(hero).toMatch(/text-expense[^"]*">\$30\.00/)
    expect(hero).toMatch(/text-expense[^"]*">\$3\.00/)
    expect(hero).toMatch(/text-income[^"]*">\$80\.00/)
    expect(hero).toMatch(/text-foreground[^"]*">\$50\.00/)
    expect(render(<HomeHabitStats ongoing={false} elapsed={10} currency="USD" summary={summary} />))
      .toMatch(/text-expense[^"]*">\$3\.00/)
    const hidden = render(<HomeHero {...props} hidden summary={summary} />)
    expect(hidden).not.toMatch(/\$|--expense-rgb|No income in this period/)
    expect(hidden).toEqual(render(<HomeHero {...props} hidden summary={{...summary, income_total: 0, balance: -30}} />))
  })

  it('排行和标签只为金额使用收支色，环图和标签保留各自的分类色', () => {
    const ranks = [rank('Travel', 10), rank('Dining', 5)]
    for (const variant of ['income', 'expense'] as const) {
      const list = render(<TopCategoriesList ranks={ranks} variant={variant} />)
      expect(list).toContain(`class="text-${variant}">10.00`)
      expect(list).toMatch(/text-muted-foreground">67%/)
    }
    const donut = render(<HomeMonthCategoryDonut ranks={ranks} />)
    expect(donut).toMatch(/text-expense[^"]*">10\.00/)
    expect(donut).toContain('conic-gradient')
    const tags = render(<HomeTopTags tags={[{
      id: 'tag', name: 'Travel', color: '#123456', last_change_id: 1, tx_count: 3, expense_total: 25,
      ledger_id: null, ledger_name: null, created_by_user_id: null, created_by_email: null,
    }]} />)
    expect(tags).toContain('#123456')
    expect(tags).toMatch(/text-expense[^"]*">25\.00/)
  })

  it('分类支出增减用正负号区分，减少的支出仍是支出', () => {
    const changes = render(<CategoryChanges currency="USD" day={1}
      rows={[rank('Travel', 10), rank('Dining', 4)]}
      previous={[rank('Travel', 3), rank('Dining', 9)]} onSelect={() => {}} />)
    expect(changes).toMatch(/text-expense[^"]*">\+7\.00/)
    expect(changes).toMatch(/text-expense[^"]*">-5\.00/)
  })

  it('累计支出走势与热力格跟随配色，空月和结余保持中性', () => {
    const trend = render(<HomeTrend hidden={false} scope="month" period="2024-02" startDay={1} series={props.series} />)
    expect(trend).toContain('rgb(var(--expense-rgb))')
    const heatmap = render(<HomeYearHeatmap year={2024} latest="2026-01"
      yearSeries={[entry('2024-02', 100, 120), entry('2024-04', 50, 10)]} />)
    expect(heatmap).toContain('rgb(var(--expense-rgb) / 0.420)')
    expect(heatmap).toContain('rgb(var(--expense-rgb) / 0.250)')
    expect(heatmap).toContain('hsl(var(--muted))')
    expect(heatmap).toContain('class="text-foreground">Balance 20.00')
    expect(heatmap).toContain('class="text-foreground">Balance -40.00')
  })
})
