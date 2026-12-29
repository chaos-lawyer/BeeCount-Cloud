import type { ReadTransaction } from '@beecount/api-client'
import { useT } from '@beecount/ui'

/** Use the same semantic color for the amount and the icon. The income and
 * expense tokens follow the user's color preference in both themes. */
export function transactionAmountClass(row: ReadTransaction) {
  const kind = row.financial_details?.settlement_kind
  if (row.reimbursement_group?.length || kind === 'reimbursement_receipt') return 'text-sky-600 dark:text-sky-400'
  if (kind === 'refund') return 'text-muted-foreground'
  if (row.tx_type === 'expense') return 'text-expense'
  if (row.tx_type === 'income') return 'text-income'
  return 'text-foreground'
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
