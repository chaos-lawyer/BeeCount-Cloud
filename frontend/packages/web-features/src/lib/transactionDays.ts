import type { ReadTransaction } from '@beecount/api-client'
import { isoToDatetimeLocal } from './transactionTime'

/** Keep the API's ordering within a day, including a day split across multiple pages. */
export function transactionDays(items: readonly ReadTransaction[]) {
  const days = new Map<string, ReadTransaction[]>()
  for (const item of items) {
    const key = isoToDatetimeLocal(item.happened_at).slice(0, 10)
    const rows = days.get(key)
    if (rows) rows.push(item)
    else days.set(key, [item])
  }
  return [...days]
}

/** Account amounts use the posted currency, not the ledger conversion. */
export function accountDayTotals(rows: readonly ReadTransaction[], accountCurrency: string | null) {
  const totals = new Map<string, { income: number; expense: number }>()
  for (const row of rows) {
    // A reimbursement group reuses its first member's ID and amount.
    for (const tx of row.reimbursement_group?.length ? row.reimbursement_group : [row]) {
      if (tx.tx_type === 'transfer' || tx.exclude_from_stats) continue
      const currency = (tx.currency_code || accountCurrency || '').toUpperCase()
      const total = totals.get(currency) ?? { income: 0, expense: 0 }
      total[tx.tx_type] += Math.round(tx.amount * 100)
      totals.set(currency, total)
    }
  }
  return totals
}
