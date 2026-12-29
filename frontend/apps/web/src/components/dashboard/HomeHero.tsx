import { useState, type ReactNode } from 'react'
import { ArrowDownLeft, ArrowUpRight, CalendarDays, ChevronDown, SlidersHorizontal } from 'lucide-react'

import type {
  ReadBudget, ReadLedger, WorkspaceAnalyticsSeriesItem, WorkspaceAnalyticsSummary, WorkspaceLedgerCounts,
} from '@beecount/api-client'
import { Amount, currentMonthRange, periodRangeText, type BudgetUsage } from '@beecount/web-features'
import { useLocale, useT } from '@beecount/ui'

import { elapsedPeriodDays, rangeMetrics } from '../../lib/homeMetrics'
import { AmountVisibilityButton } from '../AmountVisibility'
import { HomeTrend } from './HomeTrend'

type HeroScope = 'month' | 'year' | 'all'
interface Props {
  ledgers: ReadLedger[]
  currentLedgerId?: string
  monthSummary?: WorkspaceAnalyticsSummary
  monthSeries?: WorkspaceAnalyticsSeriesItem[]
  lastMonthSeries?: WorkspaceAnalyticsSeriesItem[]
  yearSummary?: WorkspaceAnalyticsSummary
  yearSeries?: WorkspaceAnalyticsSeriesItem[]
  allSummary?: WorkspaceAnalyticsSummary
  allSeries?: WorkspaceAnalyticsSeriesItem[]
  ledgerCounts?: WorkspaceLedgerCounts
  budgets?: ReadBudget[]
  budgetUsageById?: Record<string, BudgetUsage>
  hidden?: boolean
  toggleAmounts?: () => void
  organize?: () => void
  tasks?: ReactNode
}

function Metric({ title, value, note }: {title: ReactNode; value: ReactNode; note?: ReactNode}) {
  return <div className="flex min-w-0 flex-col justify-between gap-2 [container-type:inline-size] border-l px-3 first:border-0 odd:max-lg:border-l-0 sm:px-5 xl:px-6">
    <dt className="flex items-center gap-1.5 text-[13px] font-medium text-muted-foreground">{title}</dt>
    <dd className="overflow-x-auto whitespace-nowrap text-[clamp(1rem,14cqw,1.75rem)] font-semibold leading-tight tracking-tight tabular-nums">{value}</dd>
    <dd className="text-xs text-muted-foreground">{note}</dd>
  </div>
}

export function HomeHero({
  ledgers, currentLedgerId, monthSummary, monthSeries, lastMonthSeries, yearSummary, yearSeries, allSummary,
  allSeries, ledgerCounts, budgets, budgetUsageById, hidden = false, toggleAmounts, organize, tasks,
}: Props) {
  const t = useT()
  const { locale } = useLocale()
  const [scope, setScope] = useState<HeroScope>('month')
  const ledger = currentLedgerId ? ledgers.find(l => l.ledger_id === currentLedgerId) : ledgers[0]
  const currency = ledger?.currency || 'CNY'
  const startDay = Math.max(1, Math.min(28, ledger?.month_start_day ?? 1))
  const { start } = currentMonthRange(startDay)
  const scopeLabel = t('home.scope.' + scope)
  const summary = {month: monthSummary, year: yearSummary, all: allSummary}[scope]
  const series = {month: monthSeries, year: yearSeries, all: allSeries}[scope] ?? []
  const { count, days, duration } = rangeMetrics(scope, summary, ledgerCounts)
  const income = summary?.income_total ?? 0
  const expense = summary?.expense_total ?? 0
  const balance = summary?.balance ?? income - expense
  const budget = budgets?.find(b => b.enabled && b.type === 'total')
  const used = budget && budgetUsageById?.[budget.id]?.used
  const left = budget && used != null ? budget.amount - used : undefined
  const ratio = budget && used != null && budget.amount > 0 ? used / budget.amount : undefined
  const maxFigure = Math.max(Math.abs(balance), income, expense, Math.abs(left ?? 0))
  const spacious = !hidden && maxFigure >= 1_000_000
  const period = scope === 'month' ? periodRangeText(startDay) || start.toLocaleDateString(locale, {year:'numeric', month:'long'})
    : scope === 'year' ? start.toLocaleDateString(locale, {year: 'numeric'}) : scopeLabel

  function amount(value?: number, tone: 'default' | 'positive' | 'negative' = 'default') {
    if (value == null) return '—'
    if (hidden) return '••••••'
    return <Amount compact={false} showCurrency currency={currency} value={value} tone={tone}
      className="!font-sans !text-[1em]" />
  }

  return (
    <>
      <div className="flex min-h-12 flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h1 className="text-xl font-semibold tracking-tight lg:text-2xl">{t('home.summary')}</h1>
          {toggleAmounts && <AmountVisibilityButton hidden={hidden} onToggle={toggleAmounts} />}
          <span className="text-xs font-medium text-muted-foreground">{currency}</span>
        </div>
        <div className="flex items-center gap-2">
          <label className="relative flex h-9 cursor-pointer items-center gap-2 rounded-lg border bg-card px-3 text-[13px] font-medium focus-within:ring-2 focus-within:ring-ring">
            <CalendarDays size={16} aria-hidden />{period}<ChevronDown size={15} aria-hidden />
            <select className="absolute inset-0 size-full cursor-pointer opacity-0" value={scope}
              aria-label={t('home.period')} onChange={e => setScope(e.target.value as HeroScope)}>
              {['month','year','all'].map(value => <option key={value} value={value}>{t('home.scope.' + value)}</option>)}
            </select>
          </label>
          {organize && !hidden && <button type="button" onClick={organize} title={t('home.ux.organize')}
            aria-label={t('home.ux.organize')} className="grid size-9 place-items-center rounded-lg text-muted-foreground hover:bg-muted">
            <SlidersHorizontal size={18} />
          </button>}
        </div>
      </div>
      <dl className={`grid gap-y-6 rounded-2xl border bg-card py-5 lg:py-6 ${spacious
        ? 'grid-cols-1 max-sm:[&>div]:border-0 sm:grid-cols-2 [&>div:nth-child(odd)]:border-l-0'
        : 'grid-cols-2 lg:grid-cols-[1.16fr_1fr_1fr_1fr]'}`}>
        <Metric title={t('home.scope.' + scope + '.hint')}
          value={<span className="text-[min(1.18em,15cqw)]">{amount(summary && balance)}</span>}
          note={income > 0 ? <>{t('home.saving')} {hidden ? '•••' : (100 * balance / income).toFixed(1) + '%'}</>
            : scope === 'month' && summary ? t('home.habit.savingRate.noIncome') : '—'} />
        <Metric title={<><ArrowDownLeft size={16} className="text-income" />{t('home.hero.income', {scope: scopeLabel})}</>}
          value={amount(summary && income, 'positive')}
          note={<>{t('home.ux.records', {scope: scopeLabel})} <span>{count?.toLocaleString() ?? '—'}<span>{t('home.hero.countUnit')}</span></span></>} />
        <Metric title={<><ArrowUpRight size={16} className="text-expense" />{t('home.hero.expense', {scope: scopeLabel})}</>}
          value={amount(summary && expense, 'negative')}
          note={scope === 'month' ? <>{t('home.ux.daily')} {amount(summary && expense / elapsedPeriodDays(startDay))}</>
            : null} />
        {scope === 'month' && budget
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
              note={duration != null ? t('home.ux.used', {n: duration.toLocaleString()}) : '—'} />}
      </dl>
      <div className={`grid items-start gap-4 ${tasks ? 'lg:grid-cols-[minmax(0,1.96fr)_minmax(284px,1fr)]' : ''}`}>
        <HomeTrend series={series} previous={lastMonthSeries} hidden={hidden} scope={scope} startDay={startDay} />
        {tasks}
      </div>
    </>
  )
}
