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

export interface TransactionDayOptions {
  currency: string | null
  /** An optional filtered net posting in the reporting currency. Null excludes the row. */
  postingFor?: (tx: ReadTransaction) => { amount: number } | null
}

export function transactionDayTotals(
  rows: readonly ReadTransaction[],
  { currency, postingFor }: TransactionDayOptions,
  ledgerCurrencyFor?: (row: ReadTransaction) => string | undefined,
) {
  const totals = new Map<string, { income: number; expense: number }>()
  for (const row of rows) {
    // A reimbursement group reuses its first member's ID and amount.
    for (const tx of row.reimbursement_group?.length ? row.reimbursement_group : [row]) {
      if (tx.tx_type === 'transfer') continue
      // Category postings apply their own exclusions, including settlement excess.
      // Account and tag details keep original currencies separate.
      const posting = postingFor?.(tx)
      if (postingFor ? !posting : tx.exclude_from_stats) continue
      const code = (posting ? currency : tx.currency_code || ledgerCurrencyFor?.(tx) || currency)
        ?.toUpperCase() ?? ''
      const total = totals.get(code) ?? { income: 0, expense: 0 }
      // Keep proportional FX refunds at full precision through aggregation, like category KPIs.
      total[tx.tx_type] += posting ? posting.amount * 100 : Math.round(tx.amount * 100)
      totals.set(code, total)
    }
  }
  return totals
}
