import type { ReadBudget, WorkspaceAccount, WorkspaceAnalyticsSummary, WorkspaceLedgerCounts } from '@beecount/api-client'
import { currentMonthRange, normalizeBillingDayRule, resolveLatestCreditBillingCycle, type BudgetUsage } from '@beecount/web-features'
import { budgetCalendarDays } from './budgetReserve'

export function selectedMonthRange(startDay: number, period?: string, now = new Date()) {
  if (!period) return currentMonthRange(startDay, now)
  const [year, month = 1] = period.split('-').map(Number)
  // Billing days are capped at 28. This anchor always falls within the named cycle.
  return currentMonthRange(startDay, new Date(year, month - 1, 28))
}

export function rangeMetrics(scope: 'month' | 'year' | 'all', summary?: WorkspaceAnalyticsSummary, counts?: WorkspaceLedgerCounts) {
  // The ledger-wide membership duration is never a substitute for active days.
  return {
    count: summary?.recorded_count ?? (scope === 'all' ? counts?.tx_count : undefined) ?? summary?.transaction_count,
    days: summary?.recorded_days ?? (scope === 'all' ? counts?.distinct_days : undefined) ?? summary?.distinct_days,
    duration: counts?.days_since_first_tx,
  }
}

export function elapsedPeriodDays(day = 1, now = new Date()) {
  return budgetCalendarDays(currentMonthRange(day, now).start, now) + 1
}

export function nearingBudgets(rows: ReadBudget[], usage: Record<string, BudgetUsage>) {
  return rows.filter(row => row.enabled && row.amount > 0 && usage[row.id]?.used >= row.amount * 0.9)
    .sort((a, b) => usage[b.id].used / b.amount - usage[a.id].used / a.amount)
}

// Only fetch statements for cards that could have something due within seven days.
export function dueCandidates(rows: WorkspaceAccount[], now = new Date()) {
  return rows.filter(row => {
    if (row.hidden || row.account_type !== 'credit_card' || !row.billing_day || !row.payment_due_day) return false
    if (!row.tx_count && row.balance === row.initial_balance) return false
    const cycle = resolveLatestCreditBillingCycle({
      billingDay: row.billing_day, paymentDueDay: row.payment_due_day, now,
      rule: normalizeBillingDayRule(row.billing_day_rule),
    })
    return cycle.daysUntilDue != null && cycle.daysUntilDue <= 7
  })
}
