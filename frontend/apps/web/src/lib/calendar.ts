import {
  fetchWorkspaceTransactions,
  type WorkspaceAnalyticsSeriesItem,
  type WorkspaceTransaction,
} from '@beecount/api-client'

export type DayBucket = {
  dateKey: string
  income: number
  expense: number
  net: number
  txCount?: number
  pending: number
}

export function aggregateByDay(series: WorkspaceAnalyticsSeriesItem[]): Map<string, DayBucket> {
  const days = new Map<string, DayBucket>()
  for (const item of series) {
    const income = item.income || 0
    const expense = item.expense || 0
    const pending = item.pending_conversion_count || 0
    if (!income && !expense && !item.tx_count && !pending) continue
    days.set(item.bucket, {
      dateKey: item.bucket, income, expense, pending,
      // Prevent signed zero when income and expense cancel to the cent.
      net: (Math.round(income * 100) - Math.round(expense * 100)) / 100,
      txCount: item.tx_count,
    })
  }
  return days
}

export function signedAmount(value: number, currency: string): string {
  const sign = value < 0 ? '−' : value > 0 ? '+' : ''
  return `${sign}${currency} ${Math.abs(value).toFixed(2)}`
}

export function selectedInMonth(month: string, selected: string): string {
  const [y, m] = month.split('-').map(Number)
  const last = new Date(y, m, 0).getDate()
  return `${month}-${String(Math.min(last, Number(selected.slice(8)))).padStart(2, '0')}`
}

export function calendarDayStatus(rows: WorkspaceTransaction[], bucket?: DayBucket) {
  if (bucket?.pending) return 'pending'
  if (bucket?.income || bucket?.expense) {
    return bucket.net === 0 ? 'balanced' : 'active'
  }
  if (rows.length > 0 && rows.every(row => row.exclude_from_stats)) return 'excluded'
  if (rows.length > 0 && rows.every(row => row.tx_type === 'transfer')) return 'transfers'
  if (rows.length > 0 || bucket?.txCount) return 'neutral'
  return 'empty'
}

export async function loadCalendarDay(token: string, ledgerId: string, dateKey: string, signal: AbortSignal) {
  const [y, m, d] = dateKey.split('-').map(Number)
  const dateFrom = new Date(y, m - 1, d).toISOString()
  const dateTo = new Date(y, m - 1, d + 1).toISOString()
  const rows: WorkspaceTransaction[] = []
  do {
    const request = {
      ledgerId, groupReimbursements: true, dateFrom, dateTo, limit: 200, offset: rows.length, signal,
    }
    const page = await fetchWorkspaceTransactions(token, request)
    if (signal.aborted) return []
    if (!page.items.length && rows.length < page.total) throw new Error('Incomplete calendar page')
    rows.push(...page.items)
    if (rows.length >= page.total) break
  } while (!signal.aborted)
  return rows
}
