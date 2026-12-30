import type { ReadTransaction } from '@beecount/api-client'
import { outstandingMinor } from './transactionSettlements'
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
  /** Paged lists may have an incomplete day at either end of the loaded range. */
  dayRange?: { previous: boolean; next: boolean }
  /** An optional filtered net posting in the reporting currency. Null excludes the row. */
  postingFor?: (tx: ReadTransaction, includePending: boolean) => { amount: number } | null
}

type DayAmounts = {
  expense: number
  advance: number
  income: number
  reimbursement_receipt: number
}

/** Excess is projected in ledger currency. Recover the receipt's cents at its own historic rate. */
function receiptExcessMinor(tx: ReadTransaction, amountMinor: number) {
  const native = tx.native_amount ?? tx.amount
  const excess = tx.settlement_excess_native ?? 0
  return native > 0 && excess > 0 ? Math.min(amountMinor, Math.round(amountMinor * excess / native)) : 0
}

export function transactionDayTotals(
  rows: readonly ReadTransaction[],
  { currency, postingFor }: TransactionDayOptions,
  ledgerCurrencyFor?: (row: ReadTransaction) => string | undefined,
) {
  const totals = new Map<string, DayAmounts>()
  for (const row of rows) {
    // A reimbursement group reuses its first member's ID and amount.
    const members = row.reimbursement_group
    for (const tx of members?.length ? members : [row]) {
      if (tx.tx_type === 'transfer') continue
      const details = tx.financial_details
      const advance = tx.tx_type === 'expense' && !!details?.reimbursable && !details.reimbursement_closed
      const receipt = details?.settlement_kind ?? (members?.length ? 'reimbursement_receipt' : undefined)
      // Pending balances are independent of spending. Linked receipts are excluded from ordinary
      // income by construction, except for any excess already attributed to this receipt.
      const posting = postingFor?.(tx, advance)
      if (postingFor && !posting) continue
      if (!posting && !advance && !receipt && tx.exclude_from_stats) continue
      const code = (posting ? currency : tx.currency_code || ledgerCurrencyFor?.(tx) || currency)
        ?.toUpperCase() ?? ''
      const total = totals.get(code) ?? { income: 0, expense: 0, advance: 0, reimbursement_receipt: 0 }
      if (posting) {
        // Category postings already apply split, exclusion, settlement and currency rules.
        // Keep proportional FX refunds at full precision until the final display.
        total[advance ? 'advance' : tx.tx_type] += posting.amount * 100
      } else if (tx.tx_type === 'expense') {
        total[advance ? 'advance' : 'expense'] += outstandingMinor(tx)
      } else {
        const minor = Math.round(tx.amount * 100)
        const income = receipt ? receiptExcessMinor(tx, minor) : minor
        total.income += income
        if (receipt === 'reimbursement_receipt') total.reimbursement_receipt += minor - income
      }
      totals.set(code, total)
    }
  }
  return totals
}
