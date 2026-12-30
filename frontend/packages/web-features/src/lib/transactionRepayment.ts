import type { ReadTransaction } from '@beecount/api-client'

type Transfer = Pick<ReadTransaction, 'tx_type' | 'financial_details' | 'to_account_type'>

/** Old and imported transfers have no flag. Never infer repayment from a name or a note. */
export function isRepayment(row: Transfer, destination = row.to_account_type) {
  return row.tx_type === 'transfer' && !row.financial_details?.debt_kind &&
    (row.financial_details?.is_repayment ?? destination === 'credit_card')
}

export function transactionTypeKey(row: Transfer) {
  if (row.tx_type === 'transfer' && row.financial_details?.debt_kind) {
    return `recording.debt.${row.financial_details.debt_kind}` as const
  }
  return isRepayment(row) ? 'recording.repayment' : `enum.txType.${row.tx_type}` as const
}
