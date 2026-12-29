import { useSearchParams } from 'react-router-dom'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import {
  createBudget,
  deleteBudget,
  fetchReadBudgets,
  fetchReadBudgetUsage,
  fetchWorkspaceAnalytics,
  fetchWorkspaceCategories,
  updateBudget,
  type ReadBudget,
  type ReadBudgetUsage,
  type WorkspaceCategory,
} from '@beecount/api-client'
import { Button, Card, CardContent, CardHeader, useT, useToast } from '@beecount/ui'
import {
  BudgetsPanel,
  budgetDefaults,
  currentMonthRange,
  type BudgetForm,
  type BudgetUsage,
} from '@beecount/web-features'

import { AmountVisibilityButton, useAmountVisibility } from '../../components/AmountVisibility'
import { useAttachmentCache } from '../../context/AttachmentCacheContext'
import { useAuth } from '../../context/AuthContext'
import { useLedgers } from '../../context/LedgersContext'
import { usePageCache } from '../../context/PageDataCacheContext'
import { useSyncRefresh } from '../../context/SyncSocketContext'
import { localizeError } from '../../i18n/errors'
import { useLedgerWrite } from '../../app/useLedgerWrite'
import { budgetPeriodText, priorPeriods, suggestBudgets } from '../../lib/budgetPeriods'
import { budgetCalendarDays, budgetReserveForPeriod, budgetSummary, reserveItems } from '../../lib/budgetReserve'

/**
 * 预算页 —— budgets 按账本取(账本级实体);categories 是 user-global,
 * 跨账本共享。新增字段:
 *   - 用 fetchWorkspaceTransactions 拉本预算周期内 expense 累加 used
 *   - 调 createBudget / updateBudget / deleteBudget(对齐 mobile 能力)
 */

export function BudgetsPage() {
  const { sessionUserId } = useAuth()
  const { activeLedgerId } = useLedgers()
  const preference = `budget:reserve:${sessionUserId}:${activeLedgerId}`
  return <LedgerBudgets key={preference} preference={preference} />
}

function LedgerBudgets({ preference }: { preference: string }) {
  const t = useT()
  const toast = useToast()
  const [params] = useSearchParams()
  const { token } = useAuth()
  const [hideAmounts, toggleAmounts] = useAmountVisibility()
  const { activeLedgerId, currency, currentLedger } = useLedgers()
  const { previewMap: iconPreviewByFileId, ensureLoadedMany } = useAttachmentCache()
  const { retryOnConflict, isWriteConflict } = useLedgerWrite()

  const bucket = activeLedgerId || '__none__'
  const [budgets, setBudgets] = usePageCache<ReadBudget[]>(`budgets:${bucket}:rows`, [])
  const [categories, setCategories] = usePageCache<WorkspaceCategory[]>(
    'budgets:categories',
    [],
  )
  const [suggestions, setSuggestions] = useState<ReturnType<typeof suggestBudgets>>()
  const [loadingSuggestions, setLoadingSuggestions] = useState(false)
  const [ready, setReady] = useState(false)
  const [usageById, setUsageById] = useState<Record<string, BudgetUsage | undefined>>({})
  const [reserveEnabled, setReserveEnabled] = useState(() => {
    try { return localStorage.getItem(preference) === '1' } catch { return false }
  })
  const [reserve, setReserve] = useState<ReadBudgetUsage | null>()
  const latestRequest = useRef(0)
  const toggleReserve = (enabled: boolean) => {
    latestRequest.current++
    setReserve(undefined)
    setReserveEnabled(enabled)
    try { localStorage.setItem(preference, enabled ? '1' : '0') } catch { /* Session only. */ }
  }
  const [form, setForm] = useState<BudgetForm>(budgetDefaults())

  const notifyError = useCallback(
    (err: unknown) => toast.error(localizeError(err, t), t('notice.error')),
    [toast, t],
  )
  const notifySuccess = useCallback(
    (msg: string) => toast.success(msg, t('notice.success')),
    [toast, t],
  )

  /**
   * 拉每个 budget 当前周期 used。聚合在 server SQL 完成 — 分类预算的 used
   * 含子分类支出(对齐手机端 `local_budget_repository.getBudgetUsage`)。
   * usage 请求失败时显示未知，可单独重试。
   */
  const refreshUsages = useCallback(
    async (budgetRows: ReadBudget[], request: number) => {
      if (!activeLedgerId || budgetRows.length === 0) {
        setUsageById({})
        setReserve(undefined)
        return
      }
      try {
        const resp = await fetchReadBudgetUsage(token, activeLedgerId, reserveEnabled)
        if (request !== latestRequest.current) return
        const next: Record<string, BudgetUsage> = {}
        for (const item of resp.items) {
          next[item.budget_id] = { used: item.used }
        }
        setUsageById(next)
        setReserve(resp)
      } catch (_err) {
        if (request !== latestRequest.current) return
        setUsageById({})
        setReserve(null)
      }
    },
    [token, activeLedgerId, reserveEnabled],
  )

  const refresh = useCallback(async () => {
    const request = ++latestRequest.current
    if (!activeLedgerId) {
      setBudgets([])
      setUsageById({})
      return
    }
    try {
      const [b, c] = await Promise.all([
        fetchReadBudgets(token, activeLedgerId),
        fetchWorkspaceCategories(token, {}),
      ])
      if (request !== latestRequest.current) return
      setReady(true)
      setBudgets(b)
      setCategories(c)
      void refreshUsages(b, request)
    } catch (err) {
      if (request !== latestRequest.current) return
      setReserve(null)
      setUsageById({})
      notifyError(err)
    }
    // setBudgets / setCategories 来自 usePageCache,引用稳定
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, activeLedgerId, notifyError, refreshUsages])

  useEffect(() => {
    void refresh()
    return () => { latestRequest.current++ }
  }, [refresh])

  useSyncRefresh(() => {
    void refresh()
  })

  useEffect(() => {
    const ids = categories
      .map((c) => c.icon_cloud_file_id || '')
      .filter((v) => v.trim().length > 0)
    if (ids.length > 0) ensureLoadedMany(ids)
  }, [categories, ensureLoadedMany])

  const canManage = currentLedger?.role === 'owner'
  const day = currentLedger?.month_start_day ?? 1
  const { start, end } = currentMonthRange(day)
  const period = budgetPeriodText(start, end)

  // 按需加载，前三个完整账期只提供独立草稿，确认前不写入预算。
  const loadSuggestions = async () => {
    if (!activeLedgerId || !canManage || loadingSuggestions) return
    setLoadingSuggestions(true)
    try {
      const prior = await Promise.all(priorPeriods(start).map((date) =>
        fetchWorkspaceAnalytics(token, {
          ledgerId: activeLedgerId, scope: 'month', metric: 'expense',
          period: date, tzOffsetMinutes: -new Date().getTimezoneOffset(),
        })))
      if (prior.some(p => p.series.some(row => row.pending_conversion_count))) {
        toast.error(t('budgets.suggest.missing'), t('notice.error'))
        return
      }
      setSuggestions(suggestBudgets(prior.map(p => p.category_ranks), categories))
    } catch (err) {
      notifyError(err)
    } finally {
      setLoadingSuggestions(false)
    }
  }

  // 总预算的"日均可用 / 剩余天数",对齐 mobile budget_page.dart 算法。
  const totalSummary = useMemo(() => {
    const total = budgets.find((b) => b.type === 'total')
    if (!total) return null
    const startDay = Math.max(1, Math.min(28, currentLedger?.month_start_day ?? 1))
    const now = new Date()
    const { start, end } = currentMonthRange(startDay, now)
    const daysRemaining = budgetCalendarDays(now, end)
    const used = usageById[total.id]?.used
    if (used == null) return null
    const amount = budgetReserveForPeriod(reserve, start, end)
    return {
      ...budgetSummary(total.amount, used, daysRemaining, reserveEnabled, amount),
      period: budgetPeriodText(start, end),
      items: reserveEnabled ? reserveItems(amount, reserve?.recurring_reserve_items) : null,
    }
  }, [budgets, usageById, currentLedger, reserveEnabled, reserve])

  const onSubmit = async (): Promise<boolean> => {
    if (!activeLedgerId) {
      toast.error(t('shell.selectLedgerFirst'), t('notice.error'))
      return false
    }
    const amount = Number((form.amount || '').toString().trim())
    if (!Number.isFinite(amount) || amount <= 0) {
      toast.error(t('budgets.error.amountInvalid'), t('notice.error'))
      return false
    }
    if (form.type === 'category' && !form.category_id.trim()) {
      toast.error(t('budgets.error.categoryRequired'), t('notice.error'))
      return false
    }
    const startDay = Math.round(Number(form.start_day || '1'))
    if (!Number.isFinite(startDay) || startDay < 1 || startDay > 28) {
      toast.error(t('budgets.error.startDayInvalid'), t('notice.error'))
      return false
    }
    try {
      if (form.editingId) {
        await retryOnConflict(activeLedgerId, (base) =>
          updateBudget(token, activeLedgerId, form.editingId!, base, {
            amount,
            period: form.period,
            start_day: startDay,
          }),
        )
        notifySuccess(t('budgets.notice.updated'))
      } else {
        await retryOnConflict(activeLedgerId, (base) =>
          createBudget(token, activeLedgerId, base, {
            type: form.type,
            category_id: form.type === 'category' ? form.category_id : null,
            amount,
            period: form.period,
            start_day: startDay,
          }),
        )
        notifySuccess(t('budgets.notice.created'))
      }
      setForm(budgetDefaults())
      await refresh()
      return true
    } catch (err) {
      if (isWriteConflict(err)) await refresh()
      notifyError(err)
      return false
    }
  }

  const onDelete = async (budget: ReadBudget): Promise<void> => {
    if (!activeLedgerId) return
    try {
      await retryOnConflict(activeLedgerId, (base) =>
        deleteBudget(token, activeLedgerId, budget.id, base),
      )
      notifySuccess(t('budgets.notice.deleted'))
      await refresh()
    } catch (err) {
      if (isWriteConflict(err)) await refresh()
      notifyError(err)
    }
  }

  return (
    <Card className="bc-panel">
      <CardHeader className="flex-row items-center gap-2 space-y-0">
        <h1 tabIndex={-1} className="text-lg font-semibold tracking-tight">{t('nav.budgets')}</h1>
        <AmountVisibilityButton hidden={hideAmounts} onToggle={toggleAmounts} />
      </CardHeader>
      <CardContent>
        {reserve === null && <div role="alert" className="mb-4 flex items-center gap-2 text-sm">
          {t('budgets.usageError')}
          <Button size="sm" variant="outline" onClick={() => void refresh()}>{t('recon.retry')}</Button>
        </div>}
        {!activeLedgerId ? (
          <p className="text-sm text-muted-foreground">{t('shell.selectLedgerFirst')}</p>
        ) : !ready && !budgets.length ? (
          reserve !== null && <p role="status">{t('common.loading')}</p>
        ) : (
          <BudgetsPanel
            hideAmounts={hideAmounts}
            budgets={budgets}
            categories={categories}
            usageById={usageById}
            iconPreviewUrlByFileId={iconPreviewByFileId}
            currency={currency}
            form={form}
            onFormChange={setForm}
            onSubmit={onSubmit}
            onDelete={onDelete}
            canManage={canManage && ready}
            ledgerName={currentLedger?.ledger_name}
            period={period}
            highlightId={params.get('budget')}
            suggestions={suggestions}
            loadingSuggestions={loadingSuggestions}
            onSuggest={() => void loadSuggestions()}
            totalSummary={totalSummary}
            reserveEnabled={reserveEnabled}
            onReserveChange={toggleReserve}
          />
        )}
      </CardContent>
    </Card>
  )
}
