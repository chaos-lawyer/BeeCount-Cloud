import type { FinancialDetails, ReadTransaction, WorkspaceCategory, WorkspaceTransaction } from '@beecount/api-client'
import { categoryIsChild } from '@beecount/web-features'

type Part = {id: string; name: string; amount: number}
export type CategoryPosting = {tx: WorkspaceTransaction; amount: number; parts: Part[]}

// Same cumulative rounding as services/financial_details. Allocate in ledger
// currency only after settling the original payment at its own historic rate.
export function splitNet(
  parts: NonNullable<FinancialDetails['splits']>, net: number, gross: number, priority?: string,
): Part[] {
  const total = parts.reduce((sum, part) => sum + part.amount_minor, 0)
  const refund = gross > 0 ? Math.max(0, Math.round(total * (1 - net / gross))) : 0
  const weights = parts.map(part => Math.max(0,
    part.amount_minor - (part.category_id === priority ? refund : 0)))
  const remaining = weights.reduce((sum, weight) => sum + weight, 0)
  let cumulative = 0
  let previous = 0
  return parts.map((part, i) => {
    cumulative += weights[i]
    const rounded = cumulative === remaining ? net
      : Math.floor(net * 100 * cumulative / remaining + 0.500000001) / 100
    const current = Math.max(previous, Math.min(net, rounded))
    const amount = current - previous
    previous = current
    return {id: part.category_id, name: part.category_name, amount}
  })
}

export function categoryPosting(
  selected: WorkspaceCategory | null,
  categories: WorkspaceCategory[],
  directOnly: boolean,
  currency: string,
  ledgerCurrencies: ReadonlyMap<string, string>,
) {
  const matching = new Set<string>()
  if (selected) {
    matching.add(selected.id)
    if (!directOnly) {
      for (const cat of categories) if (categoryIsChild(cat, selected)) matching.add(cat.id)
    }
  }

  // The server has already filtered non-split rows, including old name-only entries.
  return (tx: ReadTransaction, includePending = false) => {
    const details = tx.financial_details
    const base = ledgerCurrencies.get(tx.ledger_id ?? '') ?? currency
    const excess = details?.settlement_kind ? tx.settlement_excess_native ?? 0 : null
    // Only day headings request outstanding advances. Category spending and KPIs still exclude them.
    const advance = tx.tx_type === 'expense' && details?.reimbursable && !details.reimbursement_closed
    const excluded = advance ? !includePending : excess != null ? excess <= 0 : tx.exclude_from_stats
    if (!selected || tx.tx_type !== selected.kind || excluded ||
        base.toUpperCase() !== currency.toUpperCase() ||
        (tx.currency_code && tx.currency_code.toUpperCase() !== base.toUpperCase() && tx.native_amount == null)) {
      return null
    }
    const gross = excess ?? tx.native_amount ?? tx.amount
    const receipts = tx.settlement_totals
    const paidBack = (receipts?.refund_minor ?? 0) + (receipts?.reimbursement_minor ?? 0)
    const net = paidBack && tx.amount > 0
      ? Math.max(0, Math.round(tx.amount * 100) - paidBack) / Math.round(tx.amount * 100) * gross
      : gross
    if (!Number.isFinite(net)) return null
    const parts = details?.splits?.length
      ? splitNet(details.splits, net, gross, details.refund_category_id).filter(p => matching.has(p.id))
      : [{id: tx.category_id || '', name: tx.category_name || '', amount: net}]
    if (!parts.length) return null
    return {parts, amount: parts.reduce((sum, part) => sum + part.amount, 0)}
  }
}
