import { ChevronRight, Files } from 'lucide-react'
import type { ReadTransaction } from '@beecount/api-client'
import { useT } from '@beecount/ui'

import { Amount } from './Amount'
import { TransactionAccount, transactionAmountClass } from './TransactionPresentation'
import { reimbursementAmount } from '../lib/transactionSettlements'

interface Props {
  row: ReadTransaction
  hideAmounts?: boolean
  compact: boolean
  showLedger: boolean
  timestamp: React.ReactNode
  ledgerCurrency?: string
  onOpen?: () => void
}

/** Groups have no row-level edits, deletes, attachment previews or checkbox. */
export function ReimbursementGroupRow({ row, hideAmounts, compact, showLedger, timestamp, onOpen, ledgerCurrency }: Props) {
  const t = useT()
  const members = row.reimbursement_group
  if (!members?.length) return null
  const color = transactionAmountClass(row, hideAmounts)
  const first = members[0]
  const converted = ledgerCurrency && first.currency_code && first.currency_code !== ledgerCurrency
  const nativeTotal = converted && members.every(r => r.native_amount != null)
    ? members.reduce((sum, r) => sum + Math.round(r.native_amount! * 100), 0) / 100
    : null
  return (
    <div onClick={onOpen}
      className={'flex w-full items-center gap-2.5 py-2.5 text-left transition-colors hover:bg-accent/30 ' +
        (onOpen ? 'cursor-pointer ' : '') +
        (compact ? 'px-3' : 'px-4')}>
      <Files size={compact ? 16 : 18} className={'shrink-0 ' + color} aria-hidden />
      <span className="min-w-0 flex-1">
        <button type="button" disabled={!onOpen} className="flex items-center gap-1 text-sm font-medium">
          {t('settlementView.group', { count: members.length })}
          <ChevronRight size={15} aria-hidden className="shrink-0 text-muted-foreground" />
        </button>
        {(timestamp || (showLedger && first.ledger_name)) && (
          <span className="mt-1 block truncate text-xs text-muted-foreground">
            {timestamp}
            {showLedger && first.ledger_name && <>{timestamp ? ' · ' : ''}{first.ledger_name}</>}
          </span>
        )}
      </span>
      <span className="flex min-w-0 max-w-[50%] flex-col items-end gap-1 break-words text-right tabular-nums">
        <span className={color}>
          {hideAmounts ? '••••••' : <Amount value={reimbursementAmount(members)} currency={first.currency_code}
            showCurrency={!!first.currency_code} compact={false} bold size={compact ? 'md' : 'lg'} tone="inherit" />}
        </span>
        <TransactionAccount row={row} compact={compact} />
        {!hideAmounts && converted && <span className="text-xs text-muted-foreground">
          {nativeTotal == null ? t('transactions.unconverted') : `≈ ${ledgerCurrency} ${nativeTotal.toFixed(2)}`}
        </span>}
      </span>
    </div>
  )
}
