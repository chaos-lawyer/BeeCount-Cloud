import type { ReadTransaction } from '@beecount/api-client'
import { useT } from '@beecount/ui'

/** Use the same semantic color for the amount and the icon. The income and
 * expense tokens follow the user's color preference in both themes. */
export const TRANSACTION_AMOUNT_CLASS = {
  expense: 'text-expense',
  income: 'text-income',
  transfer: 'text-foreground',
  refund: 'text-muted-foreground',
  reimbursement_receipt: 'text-[#6443a0] dark:text-[#d6bdff]',
  advance: 'text-[#205da1] dark:text-[#91caff]',
  closed: 'text-muted-foreground',
} as const

type TransactionAppearance = Partial<Pick<ReadTransaction,
  'tx_type' | 'financial_details' | 'reimbursement_group' | 'settlement_totals'>> & { amount?: number | string }

export function pendingReimbursement(row: TransactionAppearance) {
  const details = row.financial_details
  if (row.tx_type !== 'expense' || !details?.reimbursable || details.reimbursement_closed) return false
  const totals = row.settlement_totals
  // A new draft has no receipts, even while its amount field is empty.
  if (!totals) return true
  return totals.reimbursement_minor + totals.refund_minor < Math.round(Number(row.amount) * 100)
}

export function transactionAmountClass(row: TransactionAppearance, masked = false) {
  if (masked) return 'text-foreground'
  if (row.reimbursement_group?.length) return TRANSACTION_AMOUNT_CLASS.reimbursement_receipt
  const details = row.financial_details
  if (details?.settlement_kind) return TRANSACTION_AMOUNT_CLASS[details.settlement_kind]
  if (row.tx_type === 'expense' && details?.reimbursable) {
    return pendingReimbursement(row) ? TRANSACTION_AMOUNT_CLASS.advance : TRANSACTION_AMOUNT_CLASS.closed
  }
  return row.tx_type ? TRANSACTION_AMOUNT_CLASS[row.tx_type] : 'text-foreground'
}

export function TransactionAccount({ row, compact }: { row: ReadTransaction; compact?: boolean }) {
  const t = useT()
  const transfer = row.tx_type === 'transfer'
  const from = row.from_account_name || '—'
  const to = row.to_account_name || '—'
  const members = row.reimbursement_group
  const first = members?.[0] ?? row
  const multiple = members?.some(item => item.account_id !== first.account_id || item.account_name !== first.account_name)
  const label = transfer ? from + ' → ' + to : multiple ? t('settlementView.multipleAccounts') : first.account_name
  if (!label || label === '-') return null

  return (
    <span title={label} className={'block max-w-full truncate text-right text-muted-foreground ' +
      (compact ? 'text-[11px]' : 'text-xs')}>
      {transfer ? (
        <span className="flex min-w-0 justify-end gap-1">
          <span className="truncate">{from}</span>
          <span className="shrink-0">→</span>
          <span className="truncate">{to}</span>
        </span>
      ) : label}
    </span>
  )
}
