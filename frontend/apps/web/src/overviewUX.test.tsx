import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type {
  ReadBudget, WorkspaceAccount, WorkspaceAnalyticsCategoryRank as Rank, WorkspaceCategory,
} from '@beecount/api-client'
import { LocaleProvider, ThemeProvider } from '@beecount/ui'
import { BudgetsPanel, budgetDefaults, currentMonthRange } from '@beecount/web-features'
import { dictionaries } from './i18n'
import { AvatarDropdown } from './components/AvatarDropdown'
import { loadNavigation } from './lib/topNavigation'
import { cumulativeTrend } from './components/dashboard/HomeTrend'
import { HomeHero } from './components/dashboard/HomeHero'
import { restoreAnalysis } from './components/dashboard/AnalysisArea'
import { categoryChanges } from './components/dashboard/CategoryChanges'
import { budgetPeriodText, priorPeriods, suggestBudgets } from './lib/budgetPeriods'
import { dueCandidates, elapsedPeriodDays, nearingBudgets, rangeMetrics } from './lib/homeMetrics'

function render(content: ReactNode) {
  return renderToStaticMarkup(<LocaleProvider dictionaries={dictionaries}>{content}</LocaleProvider>)
}
const monthlyHero = {
  scope: 'month' as const, period: '2026-03', latest: '2026-03', current: true,
  onChange: vi.fn(), startDay: 1, currency: 'USD', elapsed: 21,
}
const counts = {tx_count: 200, days_since_first_tx: 28, distinct_days: 17}
const monthly = {recorded_count: 22, recorded_days: 8, transaction_count: 18, distinct_days: 6,
  income_total: 120, expense_total: 80, balance: 40}
const rank = (id: string, total: number): Rank => ({category_id: id, category_name: 'Before', total, tx_count: 1})

describe('总览统计口径', () => {
  it('区分实际记录、纳入收支的笔数和累计使用天数', () => {
    expect(rangeMetrics('month', monthly, counts)).toEqual({count: 22, days: 8, duration: 28})
    expect(rangeMetrics('year', {...monthly, recorded_count: 150}, counts).count).toBe(150)
    expect(rangeMetrics('all', undefined, counts)).toEqual({count: 200, days: 17, duration: 28})
    expect(rangeMetrics('year', undefined, counts).days).toBeUndefined()
    const html = render(<HomeHero {...monthlyHero} summary={monthly} ledgerCounts={counts} />)
    expect(html).toContain('In use for 28 days')
    expect(html).toContain('Active days')
    expect(html).toContain('>8<span')
    expect(html).toContain('>22<span')
  })
  it('按账期内的自然日对齐上期，填补无交易日期，不在较短月份末尾虚构比较值', () => {
    const entry = (bucket: string, expense: number, income = 0) => ({bucket, expense, income, balance: income - expense})
    const series = [entry('2026-04-02', 0.2), entry('2026-03-25', 0.1, 100)]
    const now = new Date(2026, 3, 23)
    const prior = [entry('2026-02-25', 3), entry('2026-03-01', 2)]
    const chart = cumulativeTrend(series, 'expense', 'month', 25, prior, now)
    expect(chart).toHaveLength(30)
    expect(chart[0]).toEqual({bucket: '2026-03-25', total: 0.1, before: 3})
    expect(chart[4]).toEqual({bucket: '2026-03-29', total: 0.1, before: 5})
    expect(chart[29]).toEqual({bucket: '2026-04-23', total: 0.3, before: undefined})
    const balance = cumulativeTrend(series, 'balance', 'month', 25, undefined, now)
    expect(balance[29]).toEqual({bucket: '2026-04-23', total: 99.7, before: undefined})
    expect(cumulativeTrend([], 'expense', 'month', 25, prior, now)).toEqual([])
    expect(cumulativeTrend(prior, 'expense', 'month', 25, undefined, now)).toEqual([])
    const stale = cumulativeTrend(series, 'expense', 'month', 25, [entry('2026-01-15', 80)], now)
    expect(stale.every(point => point.before === undefined)).toBe(true)
  })

  it('隐藏首页金额同时移除预算占比、日均消费与趋势数据', () => {
    const props = {
      ...monthlyHero,
      summary: monthly, ledgerCounts: counts,
      budgets: [{enabled: true, type: 'total', amount: 890, id:'b'} as ReadBudget],
      budgetUsageById: {b: { used: 89 }},
    }
    const shown = render(<HomeHero {...props} />)
    expect(shown).toContain('801.00')
    expect(shown).toContain('120.00')
    expect(shown).toContain('10% used')
    const hidden = render(<HomeHero {...props} hidden />)
    expect(hidden).toContain('Amounts hidden')
    expect(hidden).not.toMatch(/801.00|120.00|10% used|33.3%/)
  })

  it('四张卡片不滚动或截断数值，保留大额负结余和超支预算的币种与分位', () => {
    const props = {
      ...monthlyHero, currency: 'HKD',
      summary: {...monthly, expense_total: 1234567890.12, income_total: 42.50, balance: -1234567847.62},
      ledgerCounts: counts,
    }
    const metrics = (content: ReactNode) => render(content).match(/<dl\b[^>]*>[\s\S]*?<\/dl>/)![0]
    const days = metrics(<HomeHero {...props} />)
    const budget = metrics(<HomeHero {...props}
      budgets={[{enabled: true, type: 'total', amount: 200, id: 'b'} as ReadBudget]}
      budgetUsageById={{b: {used: 1234567890.12}}} />)
    for (const cards of [days, budget]) {
      expect(cards.match(/<dt\b/g)).toHaveLength(4)
      expect(cards).not.toMatch(/overflow-(?:[xy]-)?(?:auto|scroll)|whitespace-nowrap|truncate|line-clamp/)
      expect(cards).toContain('HK$1,234,567,890.12')
      expect(cards).toContain('HK$42.50')
      expect(cards).toContain('-HK$1,234,567,847.62')
    }
    expect(days).toContain('>8<span')
    expect(budget).toContain('-HK$1,234,567,690.12')
    expect(metrics(<HomeHero {...props} hidden />))
      .toEqual(metrics(<HomeHero {...props} summary={monthly} hidden />))
  })

  it('历史月只展示所选月份的金额和天数，预算保持当前口径', () => {
    const html = render(<HomeHero {...monthlyHero} period="2024-02" current={false} elapsed={29}
      summary={{...monthly, expense_total: 290, income_total: 350, balance: 60}} ledgerCounts={counts}
      budgets={[{enabled: true, type: 'total', amount: 890, id:'b'} as ReadBudget]}
      budgetUsageById={{b: {used: 89}}} />)
    expect(html).toContain('Feb 2024')
    expect(html).toContain('29 days in total')
    expect(html).toContain('10.00')
    expect(html).toContain('60.00')
    expect(html).not.toMatch(/801.00|10% used|In use for 28 days|This month/)
  })

  it('自定义账期跨年、闰年和夏令时按自然日计算，含当日', () => {
    expect(elapsedPeriodDays(25, new Date(2026, 0, 3))).toBe(10)
    expect(elapsedPeriodDays(25, new Date(2024, 2, 1))).toBe(6)
    expect(elapsedPeriodDays(8, new Date(2026, 2, 10))).toBe(3)
    expect(elapsedPeriodDays(8, new Date(2026, 2, 8))).toBe(1)
  })
  it('只提示已启用、用量明确且达 90% 的预算', () => {
    const rows = ['a','b','c','d'].map(id => ({id, amount: 100, enabled: id !== 'd'} as ReadBudget))
    expect(nearingBudgets(rows, {a:{used: 90}, b:{used: 110}, d:{used: 120}}).map(r => r.id)).toEqual(['b','a'])
  })
  it('只派生7天内到期或已过期的信用卡账单，排除隐藏卡', () => {
    const cards = [8, 17, 18, 14].map(payment_due_day => ({account_type:'credit_card', tx_count:3,
      payment_due_day, billing_day: 4, hidden: payment_due_day === 14} as WorkspaceAccount))
    expect(dueCandidates(cards, new Date(2026, 11, 10)).map(c => c.payment_due_day)).toEqual([8,17])
  })
  it('保留分析区排序并忽略被移除或重复的组件', () => {
    expect(restoreAnalysis(['a', 'b'], [{id:'b', hidden:true}, {id:'b'}, {id:'deleted'}]))
      .toEqual([{id:'b', hidden:true}, {id:'a', hidden:false}])
  })
  it('变化可正可负，包括本期不再支出的分类', () => {
    const changes = categoryChanges([rank('a', 3.02), rank('b', 9), rank('c', 2)], [rank('a', 3), rank('d', 7)])
    expect(changes.map(x => x.change)).toEqual([900,-700,200])
  })
})

describe('预算入口和工具', () => {
  it('展示账本、币种和末日，空状态仅一个创建入口', () => {
    const {start, end} = currentMonthRange(25, new Date(2026, 0, 3))
    const period = budgetPeriodText(start, end)
    expect(period).toBe('2025/12/25 – 2026/01/24')
    expect(priorPeriods(start)).toEqual(['2025-11','2025-10','2025-09'])
    const html = render(<BudgetsPanel ledgerName="My ledger" currency="USD" period={period}
      budgets={[]} categories={[]} usageById={{}} form={budgetDefaults()} onSubmit={vi.fn()}
      onFormChange={vi.fn()} onDelete={vi.fn()} canManage />)
    expect(html).toContain('My ledger · USD · ' + period)
    expect(html.split(dictionaries.en['budgets.button.create'])).toHaveLength(2)
  })
  it('按稳定分类ID取三个完整周期的中位数，缺失计零且不重复纳入子分类', () => {
    const categories = ['a', 'b', 'c'].map(id => ({id, name: 'Renamed', level:id === 'c' ? 2 : 1,
      kind:'expense'} as WorkspaceCategory))
    expect(suggestBudgets([[rank('a',15),rank('b',50),rank('c',19)],[rank('a',20),rank('c',12)],[]], categories))
      .toEqual([{id:'a', name:'Renamed', amount:15}])
  })
  it('菜单未展开时不遮挡页面、置顶工具排在前面', () => {
    const html = render(<ThemeProvider><AvatarDropdown profileMe={{email:'test@demo.local', display_name:null,
      avatar_url:null, avatar_version:null}} isAdminUser={false}
      currentSection="overview" avatarMenuItems={[]} onNavigate={vi.fn()} onOpenAbout={vi.fn()}
      onLogout={vi.fn()} onOpenLogs={vi.fn()}/></ThemeProvider>)
    expect(html).toContain('aria-expanded="false"')
    expect(html).toContain(' hidden=""')
    expect(html).not.toContain(dictionaries.en['logs.open'])
    vi.stubGlobal('window', { localStorage: { getItem: (key: string) =>
      key === 'tools:pinned:user1' ? '["reconciliation"]' : null } })
    try {
      const restored = loadNavigation('user1')
      expect(restored.filter(item => item.visible).map(item => item.key))
        .toEqual(['overview', 'transactions', 'accounts', 'categories', 'tags', 'reconciliation'])
      const order = restored.map(item => item.key)
      expect(order.indexOf('reconciliation')).toBeLessThan(order.indexOf('budgets'))
    } finally { vi.unstubAllGlobals() }
  })
})
