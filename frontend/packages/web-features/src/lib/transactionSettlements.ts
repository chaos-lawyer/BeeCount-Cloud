import type { ReadTransaction } from '@beecount/api-client'
import type { useT } from '@beecount/ui'

/** A group reuses the first receipt's ID. All totals must use the members alone. */
export function reimbursementAmount(rows: ReadTransaction[]): number {
  return rows.reduce((minor, row) => minor + Math.round(row.amount * 100), 0) / 100
}

export function settlementOriginal(row: ReadTransaction) {
  const original = row.settlement_original
  return original && original.id === row.financial_details?.original_transaction_id ? original : null
}

export function settlementTitle(row: ReadTransaction, t: ReturnType<typeof useT>) {
  const count = row.reimbursement_group?.length
  if (count) return t('settlementView.group', { count })
  const kind = row.financial_details?.settlement_kind
  if (!kind) return null
  const label = t(kind === 'refund' ? 'settlementView.refund' : 'settlementView.receipt')
  const category = settlementOriginal(row)?.category_name || row.category_name
  return category ? label + ' · ' + category : label
}

export function fullRefund(row: ReadTransaction, refundMinor: number) {
  return row.tx_type === 'expense' && refundMinor > 0 && refundMinor >= Math.round(row.amount * 100)
}
