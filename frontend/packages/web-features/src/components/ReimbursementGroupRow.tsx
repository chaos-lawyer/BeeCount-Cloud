import { ChevronRight, Files } from 'lucide-react'
import type { WorkspaceTransaction } from '@beecount/api-client'
import { useT } from '@beecount/ui'

import { Amount } from './Amount'
import { reimbursementAmount } from '../lib/transactionSettlements'
import { formatTransactionTime } from '../lib/transactionTime'

interface Props {
  members: WorkspaceTransaction[]
  hideAmounts?: boolean
  compact: boolean
  showLedger: boolean
  showTime: boolean
  ledgerCurrency?: string
  onOpen?: () => void
}

/** Groups have no row-level edits, deletes, attachment previews or checkbox. */
export function ReimbursementGroupRow({ members, hideAmounts, compact, showLedger, showTime, onOpen, ledgerCurrency }: Props) {
  const t = useT()
  const first = members[0]
  const converted = ledgerCurrency && first.currency_code && first.currency_code !== ledgerCurrency
  const nativeTotal = converted && members.every(r => r.native_amount != null)
    ? members.reduce((sum, r) => sum + Math.round(r.native_amount! * 100), 0) / 100
    : null
  const account = members.every(item => item.account_id === first.account_id && item.account_name === first.account_name)
    ? first.account_name : t('settlementView.multipleAccounts')
  return (
    <button type="button" onClick={onOpen} disabled={!onOpen}
      className={'flex w-full items-center gap-2.5 py-2.5 text-left transition-colors hover:bg-accent/30 ' +
        (compact ? 'px-3' : 'px-4')}>
      <Files size={compact ? 16 : 18} className="shrink-0 text-sky-600 dark:text-sky-400" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1 text-sm font-medium">
          {t('settlementView.group', { count: members.length })}
          <ChevronRight size={15} aria-hidden className="shrink-0 text-muted-foreground" />
        </span>
        <span className="mt-1 block truncate text-xs text-muted-foreground">
          {[formatTransactionTime(first.happened_at, showTime ? 'datetime' : 'date'), account,
            showLedger && first.ledger_name].filter(Boolean).join(' · ')}
        </span>
      </span>
      <span className="flex flex-col items-end tabular-nums">
        {hideAmounts ? '••••••' : <><Amount value={reimbursementAmount(members)} currency={first.currency_code}
          showCurrency={!!first.currency_code} compact={false} bold size={compact ? 'md' : 'lg'} />
        {converted && <span className="text-xs text-muted-foreground">
          {nativeTotal == null ? t('transactions.unconverted') : `≈ ${ledgerCurrency} ${nativeTotal.toFixed(2)}`}
        </span>}</>}
      </span>
    </button>
  )
}
