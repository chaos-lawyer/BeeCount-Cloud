import { useEffect, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'

import {
  fetchWorkspaceAnalytics,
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
import { currentMonthRange, type BudgetUsage } from '@beecount/web-features'

import { useAuth } from '../../context/AuthContext'
import { useSyncRefresh } from '../../context/SyncSocketContext'
import { useLedgers } from '../../context/LedgersContext'
import {
  dispatchOpenDetailAccount,
  dispatchOpenDetailTag,
} from '../../lib/txDialogEvents'
import { priorPeriods } from '../../lib/budgetPeriods'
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

// A missing previous period removes just the comparison line. Never display
// another ledger's analytics while waiting for the new request.
function usePriorSeries(ledgerId: string | null, day: number) {
  const { token } = useAuth()
  const period = priorPeriods(currentMonthRange(day).start)[0]
  const [revision, setRevision] = useState(0)
  useSyncRefresh(() => setRevision(value => value + 1))
  const bucket = ledgerId + ':' + day + ':' + period
  const [data, setData] = useState<{bucket: string; series: WorkspaceAnalyticsSeriesItem[]}>()
  useEffect(() => {
    if (!ledgerId) return
    let active = true
    fetchWorkspaceAnalytics(token, { ledgerId, period, scope: 'month', metric: 'expense',
      tzOffsetMinutes: -new Date().getTimezoneOffset() })
      .then(result => { if (active) setData({bucket, series: result.series ?? []}) })
      .catch(() => { if (active) setData(undefined) })
    return () => { active = false }
  }, [ledgerId, token, period, bucket, revision])
  return data?.bucket === bucket ? data.series : undefined
}

export function OverviewSection({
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
}: Props) {
  const t = useT()
  const {sessionUserId} = useAuth()
  const { ledgers, activeLedgerId, currentLedger, currency } = useLedgers()

  const [hidden, toggleAmounts] = useAmountVisibility()
  const previous = usePriorSeries(activeLedgerId, currentLedger?.month_start_day ?? 1)
  const settings = useRef<HTMLDetailsElement>(null)
  const organize = () => {
    if (!settings.current) return
    settings.current.open = true
    settings.current.querySelector('summary')?.focus({preventScroll: true})
    settings.current.scrollIntoView({block: 'start'})
  }
  const preference = 'analysis:' + sessionUserId + ':' + activeLedgerId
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
      <AnalysisArea settingsRef={settings} key={preference} preference={preference}
        hidden={hidden} renderOverview={featured => <>
          <HomeHero
            ledgers={ledgers}
            currentLedgerId={activeLedgerId || undefined}
            monthSummary={currentMonthSummary || undefined}
            monthSeries={currentMonthSeries}
            yearSummary={currentYearSummary || undefined}
            yearSeries={currentYearSeries}
            allSummary={allTimeSummary || undefined}
            allSeries={allTimeSeries}
            ledgerCounts={ledgerCounts || undefined}
            budgets={budgets}
            budgetUsageById={budgetUsageById}
            hidden={hidden}
            toggleAmounts={toggleAmounts}
            organize={organize}
            lastMonthSeries={previous}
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
                  monthStartDay={currentLedger?.month_start_day}
                  monthSummary={currentMonthSummary || undefined}
                  ledgerCounts={ledgerCounts || undefined}
                  currency={currency}
                />
                <HeroInsightsRow
                  budgets={budgets.filter(row => budgetUsageById[row.id] != null)}
                  budgetUsageById={budgetUsageById}
                  anomalyMonths={analyticsData?.anomaly_months || []}
                  hasEnoughMonths={yearOccurredMonths >= 3}
                  currency={currency}
                  ledgerMonthStartDay={currentLedger?.month_start_day ?? 1}
                />
              </div>
            </details>
          )}
        </>}
        blocks={[
          { id: 'categories', title: t('home.monthDonut.title'),
            content: <HomeMonthCategoryDonut ranks={currentMonthCategoryRanks} currency={currency} /> },
          { id: 'heatmap', title: t('home.heatmap.title', {year: new Date().getFullYear()}),
            content: <HomeYearHeatmap yearSeries={currentYearSeries} currency={currency} /> },
          { id: 'assets', title: t('home.assetComp.title'),
            content: <AssetCompositionDonut accounts={accounts} /> },
          { id: 'trend', title: t('home.trendBars.title'), content:
            <MonthlyTrendBars data={analyticsData?.series || []}>
              {activeLedgerId && currentMonthSummary &&
                <CategoryChanges ledger={activeLedgerId} currency={currency} day={currentLedger?.month_start_day ?? 1}
                  rows={currentMonthCategoryRanks} onSelect={category('expense')} />}
            </MonthlyTrendBars> },
          { id: 'expenses', title: t('analytics.expenseTop5'), content:
            <TopCategoriesList ranks={analyticsData?.category_ranks || []} variant="expense"
              title={t('analytics.expenseTop5')} onClickCategory={category('expense')} /> },
          { id: 'income', title: t('analytics.incomeTop5'), content:
            <TopCategoriesList ranks={analyticsIncomeRanks} variant="income"
              title={t('analytics.incomeTop5')} onClickCategory={category('income')} /> },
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
