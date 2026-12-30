import { useCallback, useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'

import {
  fetchWorkspaceOverview,
  type ReadBudget,
  type WorkspaceAccount,
  type WorkspaceAnalytics,
  type WorkspaceCategory,
  type WorkspaceLedgerCounts,
  type WorkspaceTag,
} from '@beecount/api-client'
import { periodLabel, type BudgetUsage } from '@beecount/web-features'

import { OverviewSection } from '../../components/sections/OverviewSection'
import { useAuth } from '../../context/AuthContext'
import { useLedgers } from '../../context/LedgersContext'
import { usePageCache } from '../../context/PageDataCacheContext'
import { useSyncRefresh } from '../../context/SyncSocketContext'
import { setAppBadge } from '../../lib/pwa-badge'
import { dispatchOpenDetailCategory } from '../../lib/txDialogEvents'

/**
 * 首页 overview 仪表 —— 读多视角 analytics(year/month/all)+ ledgerCounts
 * + accounts(资产构成图)+ tags(Top 标签卡片),全部依当前 activeLedgerId
 * 切换时重拉。点 TopCategories 卡片跳 /app/transactions?q=... 交互在这里。
 *
 * 静默降级:任何 analytics 子请求失败不阻塞其它卡片,dashboard 本身有空态。
 */
export function OverviewPage() {
  const navigate = useNavigate()
  const { token } = useAuth()
  const { activeLedgerId, currentLedger } = useLedgers()

  // Overview 的所有数据按当前账本分桶 —— 切账本时读对应桶,没命中显示空
  // 态后台 refetch。accounts / tags 实体本身是 user-global,但首页 Top 卡片
  // 想看的是「当前账本里活跃的账户/标签」,所以 stats 用 ledger 过滤,
  // 缓存也按账本分桶。资产页/标签页要跨账本时另外不带 ledgerId 拉。
  const [today, setToday] = useState(() => new Date().toDateString())
  useEffect(() => {
    const tick = () => setToday(new Date().toDateString())
    const timer = window.setInterval(tick, 60000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [])
  const bucket = (activeLedgerId || '__none__') + ':' + periodLabel(new Date(), currentLedger?.month_start_day ?? 1)
  const [accounts, setAccounts] = usePageCache<WorkspaceAccount[]>(`overview:${bucket}:accounts`, [])
  const [tags, setTags] = usePageCache<WorkspaceTag[]>(`overview:${bucket}:tags`, [])
  // 当前账本下的全部分类(用于把 TopCategoriesList 里的 category_name 反查
  // 成完整 WorkspaceCategory,从而打开富统计详情弹窗)。activeLedgerId 变了
  // 重拉,避免错按本来不在当前账本的分类查 stats。
  const [categories, setCategories] = usePageCache<WorkspaceCategory[]>(
    `overview:${bucket}:categories`,
    [],
  )
  const [analyticsData, setAnalyticsData] = usePageCache<WorkspaceAnalytics | null>(
    `overview:${bucket}:analyticsData`,
    null
  )
  const [analyticsIncomeRanks, setAnalyticsIncomeRanks] = usePageCache<
    WorkspaceAnalytics['category_ranks']
  >(`overview:${bucket}:incomeRanks`, [])
  const [currentMonthSummary, setCurrentMonthSummary] = usePageCache<
    WorkspaceAnalytics['summary'] | null
  >(`overview:${bucket}:monthSummary`, null)
  const [currentMonthSeries, setCurrentMonthSeries] = usePageCache<WorkspaceAnalytics['series']>(
    `overview:${bucket}:monthSeries`,
    []
  )
  const [currentMonthCategoryRanks, setCurrentMonthCategoryRanks] = usePageCache<
    WorkspaceAnalytics['category_ranks']
  >(`overview:${bucket}:monthCategoryRanks`, [])
  const [currentYearSummary, setCurrentYearSummary] = usePageCache<
    WorkspaceAnalytics['summary'] | null
  >(`overview:${bucket}:yearSummary`, null)
  const [currentYearSeries, setCurrentYearSeries] = usePageCache<WorkspaceAnalytics['series']>(
    `overview:${bucket}:yearSeries`,
    []
  )
  const [allTimeSummary, setAllTimeSummary] = usePageCache<WorkspaceAnalytics['summary'] | null>(
    `overview:${bucket}:allSummary`,
    null
  )
  const [allTimeSeries, setAllTimeSeries] = usePageCache<WorkspaceAnalytics['series']>(
    `overview:${bucket}:allSeries`,
    []
  )
  const [ledgerCounts, setLedgerCounts] = usePageCache<WorkspaceLedgerCounts | null>(
    `overview:${bucket}:ledgerCounts`,
    null
  )
  const [budgets, setBudgets] = usePageCache<ReadBudget[]>(
    `overview:${bucket}:budgets`,
    []
  )
  const [budgetUsageById, setBudgetUsageById] = usePageCache<
    Record<string, BudgetUsage>
  >(`overview:${bucket}:budgetUsage`, {})

  const loadOverview = useCallback(async (signal?: AbortSignal) => {
    const now = new Date()
    const msd = Math.max(1, Math.min(28, currentLedger?.month_start_day ?? 1))
    const currentPeriod = periodLabel(now, msd)
    const tzOffsetMinutes = -now.getTimezoneOffset()
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || undefined
    try {
      const data = await fetchWorkspaceOverview(token, {
        ledgerId: activeLedgerId || undefined,
        period: currentPeriod,
        tzOffsetMinutes,
        timeZone,
        signal,
      })
      if (signal?.aborted) return
      setAnalyticsData(data.year_expense)
      setCurrentYearSummary(data.year_expense.summary)
      setCurrentYearSeries(data.year_expense.series || [])
      setAnalyticsIncomeRanks(data.year_income.category_ranks || [])
      setCurrentMonthSummary(data.month_expense.summary)
      setCurrentMonthSeries(data.month_expense.series || [])
      setCurrentMonthCategoryRanks(data.month_expense.category_ranks || [])
      setAllTimeSummary(data.all_expense.summary)
      setAllTimeSeries(data.all_expense.series || [])
      setLedgerCounts(data.ledger_counts)
      setAccounts(data.accounts)
      setTags(data.tags)
      setCategories(data.categories)
      setBudgets(data.budgets)
      const usageMap: Record<string, BudgetUsage> = {}
      for (const it of data.budget_usage?.items || []) {
        usageMap[it.budget_id] = { used: it.used }
      }
      setBudgetUsageById(usageMap)
    } catch (err) {
      if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) return
      // dashboard 静默降级
    }
    // set* 为 usePageCache 稳定 setter
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [today, token, activeLedgerId, currentLedger?.month_start_day])

  useEffect(() => {
    const controller = new AbortController()
    void loadOverview(controller.signal)
    return () => controller.abort()
  }, [loadOverview])

  // mobile 端或其它 tab 写入后 WS / poller 推事件时单次刷新聚合数据。
  useSyncRefresh(() => {
    void loadOverview()
  })

  // 把 Top 卡片的点击事件优先按 category_id 反查成 WorkspaceCategory 后弹详情;
  // 反查不到(分类被删 / name 是 "Uncategorized" / 异步 race)兜底跳交易页。
  const onCategoryClickFromHome = useCallback(
    (
      name: string,
      kind: 'expense' | 'income',
      categoryId?: string | null,
      directOnly = false,
    ) => {
      const trimmed = (name || '').trim()
      const cid = (categoryId || '').trim()
      if (!trimmed && !cid) {
        navigate(`/app/transactions`)
        return
      }
      const cat =
        (cid ? categories.find((c) => c.id === cid) : undefined) ||
        categories.find(
          (c) =>
            (c.name || '').trim().toLowerCase() === trimmed.toLowerCase() &&
            (c.kind || '').toLowerCase() === kind,
        )
      if (cat) {
        // 首页 Top 分类卡片 → 默认当前账本,跟 OverviewPage 其它图表口径一致。
        dispatchOpenDetailCategory(cat, { defaultScope: 'current', directOnly })
        return
      }
      const params = new URLSearchParams()
      if (cid) {
        params.set('category_sync_id', cid)
        if (trimmed) params.set('category_name', trimmed)
        if (directOnly) params.set('direct_only', 'true')
      } else {
        params.set('q', trimmed)
      }
      if (activeLedgerId) params.set('ledger', activeLedgerId)
      navigate(`/app/transactions?${params.toString()}`)
    },
    [categories, navigate, activeLedgerId],
  )

  // PWA dock badge:统计本月超支预算条数,写到 navigator.setAppBadge。
  // 用户安装 PWA 后,即使应用没在前台,dock 图标也会显示一个小红点(数字),
  // 提醒「有预算超了」。浏览器不支持 Badging API 时静默 no-op。
  const overBudgetCount = useMemo(() => {
    if (!budgets || budgets.length === 0) return 0
    let count = 0
    for (const b of budgets) {
      if (!b.enabled) continue
      const used = budgetUsageById[b.id]?.used ?? 0
      if (used > b.amount) count += 1
    }
    return count
  }, [budgets, budgetUsageById])

  useEffect(() => {
    // setAppBadge 内部已处理不支持/失败,这里 fire-and-forget 即可
    void setAppBadge(overBudgetCount)
  }, [overBudgetCount])

  return (
    <OverviewSection
      accounts={accounts}
      categories={categories}
      tags={tags}
      currentMonthSummary={currentMonthSummary}
      currentMonthSeries={currentMonthSeries}
      currentMonthCategoryRanks={currentMonthCategoryRanks}
      currentYearSummary={currentYearSummary}
      currentYearSeries={currentYearSeries}
      allTimeSummary={allTimeSummary}
      allTimeSeries={allTimeSeries}
      analyticsData={analyticsData}
      analyticsIncomeRanks={analyticsIncomeRanks}
      ledgerCounts={ledgerCounts}
      budgets={budgets}
      budgetUsageById={budgetUsageById}
      onJumpToTransactionsWithQuery={(q) => {
        // 把关键词(通常是分类名)作为 URL query 传过去,TransactionsPage
        // 在 useState 初始化时会读取 `?q=` 填到 listQuery。
        const suffix = q ? `?q=${encodeURIComponent(q)}` : ''
        navigate(`/app/transactions${suffix}`)
      }}
      onCategoryClickFromTop={onCategoryClickFromHome}
    />
  )
}
