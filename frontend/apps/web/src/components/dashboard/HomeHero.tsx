import type { ComponentProps, ReactNode } from 'react'
import { ArrowDownLeft, ArrowUpRight, SlidersHorizontal } from 'lucide-react'

import type {
  ReadBudget, WorkspaceAnalyticsSeriesItem, WorkspaceAnalyticsSummary, WorkspaceLedgerCounts,
} from '@beecount/api-client'
import { Amount, type BudgetUsage } from '@beecount/web-features'
import { useT } from '@beecount/ui'

import { rangeMetrics } from '../../lib/homeMetrics'
import { AmountVisibilityButton } from '../AmountVisibility'
import { HomeTrend } from './HomeTrend'
import { OverviewPeriodPicker } from './OverviewPeriodPicker'

interface Props extends ComponentProps<typeof OverviewPeriodPicker> {
  startDay: number
  currency: string
  current: boolean
  caption?: string
  placeholder?: string
  elapsed?: number
  summary?: WorkspaceAnalyticsSummary
  series?: WorkspaceAnalyticsSeriesItem[]
  lastMonthSeries?: WorkspaceAnalyticsSeriesItem[]
  ledgerCounts?: WorkspaceLedgerCounts
  budgets?: ReadBudget[]
  budgetUsageById?: Record<string, BudgetUsage>
  hidden?: boolean
  toggleAmounts?: () => void
  organize?: () => void
  sidePanel?: ReactNode
  onAddForDate?: (day: string) => void
}

function Metric({ title, value, note }: {title: ReactNode; value: ReactNode; note?: ReactNode}) {
  return <div className="flex min-w-0 flex-col justify-between gap-2 [container-type:inline-size] [overflow-wrap:anywhere] [@container(max-width:18rem)]:col-span-full rounded-[14px] border bg-card p-3 sm:p-5 xl:px-6">
    <dt className="flex items-center gap-1.5 text-[13px] font-medium text-muted-foreground">{title}</dt>
    <dd className="text-[clamp(1rem,13cqw,1.875rem)] font-semibold leading-tight tracking-tight tabular-nums">{value}</dd>
    <dd className="text-xs text-muted-foreground">{note}</dd>
  </div>
}

export function HomeHero({
  scope, period, latest, onChange, current, caption, placeholder, currency, startDay, elapsed,
  summary, series = [], lastMonthSeries, ledgerCounts, budgets, budgetUsageById,
  hidden = false, toggleAmounts, organize, sidePanel, onAddForDate,
}: Props) {
  const t = useT()
  const scopeLabel = t((current ? 'home.scope.' : 'home.period.') + scope)
  const { count, days, duration } = rangeMetrics(scope, summary, ledgerCounts)
  const income = summary?.income_total ?? 0
  const expense = summary?.expense_total ?? 0
  const balance = summary?.balance ?? income - expense
  const budget = current && scope === 'month' ? budgets?.find(b => b.enabled && b.type === 'total') : undefined
  const used = budget && budgetUsageById?.[budget.id]?.used
  const left = budget && used != null ? budget.amount - used : undefined
  const ratio = budget && used != null && budget.amount > 0 ? used / budget.amount : undefined
  const maxFigure = Math.max(Math.abs(balance), Math.abs(income), Math.abs(expense), Math.abs(left ?? 0))
  const spacious = !hidden && maxFigure >= 1_000_000

  function amount(value?: number, tone: 'default' | 'positive' | 'negative' = 'default') {
    if (value == null) return '—'
    if (hidden) return '••••••'
    // 按卡片内容宽度为整数、千分位、小数、币种和负号留位。大字体下允许自然换行。
    const digits = Math.round(Math.abs(value)).toString().length
    const groups = Math.floor((digits - 1) / 3)
    const symbol = currency.toUpperCase() === 'HKD' ? 3 : 1
    const widthEm = (digits + 2 + symbol) * 0.65 + (groups + 1) * 0.35 + (value < 0 ? 0.45 : 0)
    return <span style={{ fontSize: `clamp(0.75rem, ${100 / widthEm}cqw, 1em)` }}>
      <Amount compact={false} showCurrency currency={currency} value={value} tone={tone}
        className="!font-sans !text-[1em] !leading-[inherit]" />
    </span>
  }

  return (
    <>
      <div className="flex min-h-12 flex-wrap items-center gap-x-1.5 gap-y-2 md:gap-2">
        <div className="mr-auto flex items-center gap-2">
          <h1 className="text-xl font-semibold tracking-tight lg:text-2xl">{t('home.summary')}</h1>
          {toggleAmounts && <AmountVisibilityButton hidden={hidden} onToggle={toggleAmounts} />}
          <span className="text-xs font-medium text-muted-foreground">{currency}</span>
        </div>
        <OverviewPeriodPicker scope={scope} period={period} latest={latest} onChange={onChange} />
        {organize && !hidden && <button type="button" onClick={organize} title={t('home.ux.organize')}
          aria-label={t('home.ux.organize')} className="grid size-9 place-items-center md:order-3 rounded-lg text-muted-foreground hover:bg-muted">
          <SlidersHorizontal size={18} />
        </button>}
        {caption && <div className="order-last w-full text-right text-xs tabular-nums text-muted-foreground">{caption}</div>}
      </div>
      <dl className={`grid [container-type:inline-size] gap-2.5 sm:gap-4 ${spacious
        ? 'grid-cols-1 sm:grid-cols-2 xl:grid-cols-4'
        : 'grid-cols-2 lg:grid-cols-4'}`}>
        <Metric title={<><ArrowUpRight size={16} className="text-expense" />{t('home.hero.expense', {scope: scopeLabel})}</>}
          value={amount(summary && expense, 'negative')}
          note={elapsed ? <>{t('home.ux.daily')} {amount(summary && expense / elapsed, 'negative')}</>
            : null} />
        <Metric title={<><ArrowDownLeft size={16} className="text-income" />{t('home.hero.income', {scope: scopeLabel})}</>}
          value={amount(summary && income, 'positive')}
          note={<>{t('home.ux.records', {scope: scopeLabel})} <span>{count?.toLocaleString() ?? '—'}<span>{t('home.hero.countUnit')}</span></span></>} />
        <Metric title={current ? t('home.scope.' + scope + '.hint') : t('home.period.balance', {scope: scopeLabel})}
          value={<span className="text-[min(1.18em,15cqw)]">{amount(summary && balance)}</span>}
          note={summary && (hidden || income > 0) ? <>{t('home.saving')} {hidden ? '•••' : (100 * balance / income).toFixed(1) + '%'}</>
            : summary ? t('home.period.noIncome') : '—'} />
        {budget
          ? <Metric title={t('home.ux.remaining')} value={amount(left, left != null && left < 0 ? 'negative' : 'default')}
              note={ratio != null && !hidden
                ? <div className="space-y-1.5">
                    <div className="h-[5px] overflow-hidden rounded-full bg-muted">
                      <div className={`h-full rounded-full ${ratio > 1 ? 'bg-expense' : 'bg-primary'}`}
                        style={{width: Math.max(0, Math.min(100, 100 * ratio)) + '%'}} />
                    </div>
                    <div>{t('home.budgetUse', {n: Math.round(ratio * 100)})} · {amount(budget.amount)}</div>
                  </div> : amount(budget.amount)} />
          : <Metric title={t('home.ux.active', {scope: scopeLabel})}
              value={<>{days?.toLocaleString() ?? '—'}<span className="ml-1 text-xs font-normal">{t('home.hero.daysUnit')}</span></>}
              note={!current && elapsed ? t('home.period.days', {n: elapsed})
                : duration != null ? t('home.ux.used', {n: duration.toLocaleString()}) : '—'} />}
      </dl>
      <div className={`grid gap-4 ${sidePanel ? 'lg:grid-cols-[minmax(0,1.65fr)_minmax(370px,1fr)]' : ''}`}>
        <HomeTrend placeholder={placeholder} period={period} series={series} previous={lastMonthSeries}
          hidden={hidden} scope={scope} startDay={startDay} onAddForDate={onAddForDate} />
        {sidePanel}
      </div>
    </>
  )
}
