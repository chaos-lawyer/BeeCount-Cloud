import { useRef } from 'react'
import { ChevronDown } from 'lucide-react'

import {
  type ReadBudget,
  type WorkspaceAccount,
  type WorkspaceAnalytics,
  type WorkspaceAnalyticsSeriesItem,
  type WorkspaceAnalyticsSummary,
  type WorkspaceCategory,
  type WorkspaceLedgerCounts,
  type WorkspaceTag,
} from '@beecount/api-client'
import { useT } from '@beecount/ui'
import type { BudgetUsage } from '@beecount/web-features'

import { useAuth } from '../../context/AuthContext'
import { useOverviewPeriod } from '../../hooks/useOverviewPeriod'
import { useLedgers } from '../../context/LedgersContext'
import {
  addTransactionForDate,
  dispatchOpenDetailAccount,
  dispatchOpenDetailTag,
} from '../../lib/txDialogEvents'
import { useAmountVisibility } from '../AmountVisibility'
import { OverviewRecentTransactions } from '../dashboard/OverviewRecentTransactions'
import { HeroInsightsRow } from '../dashboard/HeroInsightsRow'
import { CategoryChanges } from '../dashboard/CategoryChanges'
import { AnalysisArea } from '../dashboard/AnalysisArea'
import { HomeTasks } from '../dashboard/HomeTasks'
import { HomeHero } from '../dashboard/HomeHero'
import { HomeHabitStats } from '../dashboard/HomeHabitStats'
import { HomeYearHeatmap } from '../dashboard/HomeYearHeatmap'
import { HomeMonthCategoryDonut } from '../dashboard/HomeMonthCategoryDonut'
import { HomeTopTags } from '../dashboard/HomeTopTags'
import { HomeTopAccounts } from '../dashboard/HomeTopAccounts'
import { AssetCompositionDonut } from '../dashboard/AssetCompositionDonut'
import { MonthlyTrendBars } from '../dashboard/MonthlyTrendBars'
import { TopCategoriesList } from '../dashboard/TopCategoriesList'

interface Props {
  accounts: WorkspaceAccount[]
  categories?: WorkspaceCategory[]
  tags: WorkspaceTag[]
  currentMonthSummary: WorkspaceAnalyticsSummary | null
  currentMonthSeries: WorkspaceAnalyticsSeriesItem[]
  currentMonthCategoryRanks: WorkspaceAnalytics['category_ranks']
  currentYearSummary: WorkspaceAnalyticsSummary | null
  currentYearSeries: WorkspaceAnalyticsSeriesItem[]
  allTimeSummary: WorkspaceAnalyticsSummary | null
  allTimeSeries: WorkspaceAnalyticsSeriesItem[]
  analyticsData: WorkspaceAnalytics | null
  analyticsIncomeRanks: WorkspaceAnalytics['category_ranks']
  ledgerCounts: WorkspaceLedgerCounts | null
  /** 当前账本预算 + 各 budget 当周期 used。空数组 → BudgetUsagePanel 不显示。 */
  budgets: ReadBudget[]
  budgetUsageById: Record<string, BudgetUsage>
  onJumpToTransactionsWithQuery: (query: string) => void
  /** Top 卡片点击分类名时的钩子 — page 端反查 WorkspaceCategory 后派发详情。
   *  没传则 Top 卡片回退到 onJumpToTransactionsWithQuery。 */
  onCategoryClickFromTop?: (
    name: string,
    kind: 'expense' | 'income',
    categoryId?: string | null,
    directOnly?: boolean,
  ) => void
}

export function OverviewSection(props: Props) {
  const { sessionUserId } = useAuth()
  const { activeLedgerId, currentLedger } = useLedgers()
  const startDay = Math.max(1, Math.min(28, currentLedger?.month_start_day ?? 1))
  const preference = 'analysis:' + sessionUserId + ':' + activeLedgerId
  return <LedgerOverview key={preference + ':' + startDay} {...props} preference={preference} startDay={startDay} />
}

function LedgerOverview({
  preference,
  startDay,
  accounts,
  categories = [],
  tags,
  currentMonthSummary,
  currentMonthSeries,
  currentMonthCategoryRanks,
  currentYearSummary,
  currentYearSeries,
  allTimeSummary,
  allTimeSeries,
  analyticsData,
  analyticsIncomeRanks,
  ledgerCounts,
  budgets,
  budgetUsageById,
  onJumpToTransactionsWithQuery,
  onCategoryClickFromTop,
}: Props & {preference: string; startDay: number}) {
  const t = useT()
  const { activeLedgerId, currentLedger, currency } = useLedgers()

  const [hidden, toggleAmounts] = useAmountVisibility()
  const onAddForDate = addTransactionForDate(currentLedger)
  const view = useOverviewPeriod(preference, activeLedgerId, startDay, hidden)
  const { scope, period, latest, range, selected, previous } = view
  const summary = range.current
    ? {month: currentMonthSummary, year: currentYearSummary, all: allTimeSummary}[scope]
    : selected?.summary
  const series = range.current
    ? {month: currentMonthSeries, year: currentYearSeries, all: allTimeSeries}[scope]
    : selected?.series ?? []
  const expenseRanks = !range.current || scope === 'all' ? selected?.category_ranks
    : scope === 'year' ? analyticsData?.category_ranks : currentMonthCategoryRanks
  const incomeRanks = scope === 'year' && range.current ? analyticsIncomeRanks : view.income?.category_ranks
  const elapsed = scope === 'all' ? ledgerCounts?.days_since_first_tx : range.days
  const heatYear = (scope === 'all' ? latest : period).slice(0, 4)
  const heatSeries = scope === 'year' ? series
    : heatYear === latest.slice(0, 4) ? currentYearSeries : allTimeSeries
  const trendTitle = t(scope === 'month' ? 'home.periodChart.days'
    : scope === 'year' ? 'home.trendBars.title' : 'home.periodChart.years')
  // A pending or failed query is not an empty period. In particular, avoid
  // displaying a zero total on the donut until category data is available.
  const placeholder = view.failed ? '—' : t('common.loading')
  const waiting = (title: string) => (
    <section className="flex min-h-60 flex-col rounded-2xl border bg-card p-5">
      <h3 className="text-base font-semibold">{title}</h3>
      <div className="grid flex-1 place-items-center text-sm text-muted-foreground">{placeholder}</div>
    </section>
  )
  const settings = useRef<HTMLDetailsElement>(null)
  const organize = () => {
    if (!settings.current) return
    settings.current.open = true
    settings.current.querySelector('summary')?.focus({preventScroll: true})
    settings.current.scrollIntoView({block: 'start'})
  }
  const category = (kind: 'expense' | 'income') => (name: string, id?: string | null, directOnly?: boolean) =>
    onCategoryClickFromTop ? onCategoryClickFromTop(name, kind, id, directOnly) : onJumpToTransactionsWithQuery(name)
  const yearOccurredMonths = (analyticsData?.series || []).filter(
    (s) => s.expense > 0,
  ).length

  const tasks = currentLedger && <HomeTasks key={currentLedger.ledger_id} ledger={currentLedger}
    accounts={accounts} budgets={budgets} usage={budgetUsageById} hidden={hidden}
    days={currentMonthSummary?.recorded_days ?? currentMonthSummary?.distinct_days} />
  return (
    <div className="space-y-4">
      <AnalysisArea settingsRef={settings} preference={preference}
        displaySettings={
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-card px-3 py-3">
            <div>
              <div className="text-sm font-medium">{t('home.period.default')}</div>
              <div className="text-xs text-muted-foreground">{t('home.period.local')}</div>
              {view.unsaved && <div role="alert" className="text-xs text-destructive">{t('home.period.unsaved')}</div>}
            </div>
            <div role="group" aria-label={t('home.period.default')} className="flex rounded-lg bg-muted p-1">
              {(['month', 'year'] as const).map(value =>
                <button type="button" key={value} data-testid={'overview-default-' + value}
                  aria-pressed={view.defaultScope === value} onClick={() => view.onDefaultChange(value)}
                  className={`h-9 min-w-12 rounded-md px-3 text-sm focus-visible:ring-2 focus-visible:ring-ring ${
                    view.defaultScope === value ? 'bg-card font-semibold shadow-sm' : 'text-muted-foreground hover:text-foreground'
                  }`}>
                  {t('home.picker.' + value)}
                </button>)}
            </div>
          </div>
        }
        hidden={hidden} renderOverview={featured => <>
          {view.failed && <div role="alert" className="flex items-center justify-between gap-2 rounded-xl border bg-card px-3 py-2 text-sm">
            {t('home.period.error')}
            <button type="button" onClick={view.retry} className="px-2 py-1 font-medium underline">{t('home.period.retry')}</button>
          </div>}
          <HomeHero
            onAddForDate={onAddForDate}
            scope={scope} period={period} latest={latest} onChange={view.onChange}
            currency={currency} startDay={startDay} current={range.current} caption={range.caption}
            summary={summary ?? undefined} series={series} elapsed={elapsed}
            placeholder={!summary && !range.current ? placeholder : undefined}
            ledgerCounts={ledgerCounts || undefined}
            budgets={budgets}
            budgetUsageById={budgetUsageById}
            hidden={hidden}
            toggleAmounts={toggleAmounts}
            organize={organize}
            lastMonthSeries={previous?.series}
            sidePanel={featured ?? tasks}
          />
          <div className={featured && tasks ? 'grid items-start gap-4 xl:grid-cols-[minmax(0,1.65fr)_minmax(370px,1fr)]' : undefined}>
            {currentLedger && <OverviewRecentTransactions key={currentLedger.ledger_id} ledger={currentLedger}
              categories={categories} hidden={hidden} />}
            {featured && tasks}
          </div>
          {!hidden && (
            <details className="group rounded-2xl border bg-card px-4 lg:px-[22px]">
              <summary className="flex min-h-14 cursor-pointer list-none items-center justify-between gap-2 text-sm font-semibold [&::-webkit-details-marker]:hidden">
                {t('home.details')}<ChevronDown className="size-4 group-open:rotate-180" aria-hidden />
              </summary>
              <div className="pb-4">
                <HomeHabitStats
                  elapsed={elapsed} ongoing={range.current && scope !== 'all'}
                  summary={summary ?? undefined}
                  ledgerCounts={ledgerCounts || undefined}
                  currency={currency}
                />
                <HeroInsightsRow
                  budgets={budgets.filter(row => budgetUsageById[row.id] != null)}
                  budgetUsageById={budgetUsageById}
                  anomalyMonths={analyticsData?.anomaly_months || []}
                  hasEnoughMonths={yearOccurredMonths >= 3}
                  currency={currency}
                  ledgerMonthStartDay={startDay}
                />
              </div>
            </details>
          )}
        </>}
        blocks={[
          { id: 'categories', title: t('home.periodChart.categories'),
            content: expenseRanks ? <HomeMonthCategoryDonut ranks={expenseRanks} currency={currency} />
              : waiting(t('home.periodChart.categories')) },
          { id: 'heatmap', title: t('home.heatmap.title', {year: heatYear}),
            content: scope === 'year' && !summary ? waiting(t('home.heatmap.title', {year: heatYear}))
              : <HomeYearHeatmap year={Number(heatYear)} latest={latest} yearSeries={heatSeries} currency={currency} /> },
          { id: 'assets', title: t('home.assetComp.title'),
            content: <AssetCompositionDonut accounts={accounts} /> },
          { id: 'trend', title: trendTitle, content:
            !summary ? waiting(trendTitle) : <MonthlyTrendBars onAddForDate={onAddForDate} data={series} scope={scope} period={period} startDay={startDay} title={trendTitle}>
              {scope === 'month' && activeLedgerId && summary && previous &&
                <CategoryChanges currency={currency} day={startDay} period={period} previous={previous.category_ranks}
                  rows={expenseRanks ?? []} onSelect={category('expense')} />}
            </MonthlyTrendBars> },
          { id: 'expenses', title: t('home.topCat.expenseTitle'), content:
            expenseRanks ? <TopCategoriesList ranks={expenseRanks} variant="expense" onClickCategory={category('expense')} />
              : waiting(t('home.topCat.expenseTitle')) },
          { id: 'income', title: t('home.topCat.incomeTitle'), content:
            incomeRanks ? <TopCategoriesList ranks={incomeRanks} variant="income" onClickCategory={category('income')} />
              : waiting(t('home.topCat.incomeTitle')) },
          { id: 'tags', title: t('home.topTags.title'), content:
            <HomeTopTags tags={tags} currency={currency}
              onSelectTag={tag => dispatchOpenDetailTag(tag, {defaultScope: 'current'})} /> },
          { id: 'accounts', title: t('home.topAccounts.title'), content:
            <HomeTopAccounts accounts={accounts} currency={currency}
              onSelectAccount={acc => dispatchOpenDetailAccount(acc, {defaultScope: 'current'})} /> },
        ]} />
    </div>
  )
}
