import type { ReadTransaction } from '@beecount/api-client'
import type { useT } from '@beecount/ui'
import Decimal from 'decimal.js-light'

// All linked receipts are included, even when the original is on a different day or page.
export function outstandingMinor(row: ReadTransaction) {
  const totals = row.settlement_totals
  return Math.max(0, Math.round(row.amount * 100)
    - (totals?.refund_minor ?? 0) - (totals?.reimbursement_minor ?? 0))
}

/** A group reuses the first receipt's ID. All totals must use the members alone. */
export function reimbursementAmount(rows: ReadTransaction[]): number {
  return rows.reduce((minor, row) => minor + Math.round(row.amount * 100), 0) / 100
}

/** 列表展示和排序共用。保留原单金额供详情、编辑及现金流水统计使用。 */
export function transactionListAmounts(row: ReadTransaction) {
  const members = row.reimbursement_group
  if (members?.length) {
    return {
      amount: reimbursementAmount(members),
      nativeAmount: members.every(member => member.native_amount != null)
        ? members.reduce((sum, member) => sum + Math.round(member.native_amount! * 100), 0) / 100
        : null,
    }
  }

  const { amount, native_amount: nativeAmount } = row
  const refunded = row.settlement_totals?.refund_minor ?? 0
  if (row.tx_type !== 'expense' || refunded <= 0) return { amount, nativeAmount }

  // 退款按原币分累计，报销到账单独展示。折算保留原单快照精度，按比例计算后再舍入到分。
  const original = Math.round(amount * 100)
  const remaining = Math.max(0, original - refunded)
  return {
    amount: remaining / 100,
    nativeAmount: nativeAmount == null || original <= 0 ? nativeAmount
      : new Decimal(nativeAmount).times(remaining).div(original).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber(),
  }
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
