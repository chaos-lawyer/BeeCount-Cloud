import { useId, type ReactNode } from 'react'
import type { SettlementSummary, WorkspaceTransaction } from '@beecount/api-client'
import { useT } from '@beecount/ui'
import { Amount, formatTransactionTime, fullRefund, reimbursementAmount, settlementOriginal, TRANSACTION_AMOUNT_CLASS, TransactionDateButton } from '@beecount/web-features'
import { ChevronRight, CornerDownRight } from 'lucide-react'

import type { SettlementTarget } from '../../lib/settlementNavigation'

export type OpenSettlement = (target: SettlementTarget) => void

interface LinkActions {
  hideAmounts?: boolean
  onOpen: OpenSettlement
  onAddForDate?: (day: string) => void
}

/** Keep the entire row clickable, with a separate, focusable date above it. */
function SettlementLink({ title, happenedAt, details, amount, original, onOpen, onAddForDate, className }: {
  title: string
  happenedAt?: string
  details?: string | null
  amount: ReactNode
  original?: boolean
  onOpen?: () => void
  onAddForDate?: LinkActions['onAddForDate']
  className: string
}) {
  const id = useId()
  const day = formatTransactionTime(happenedAt, 'date')
  const timestamp = original ? day : formatTransactionTime(happenedAt, 'datetime')
  const suffix = timestamp.slice(day.length) + (details ? ' · ' + details : '')
  return (
    <div className={`relative flex w-full items-center gap-2 rounded-lg px-3 py-2 transition-colors ${className}`}>
      {original && <CornerDownRight size={15} aria-hidden className="shrink-0 text-muted-foreground" />}
      <span className="min-w-0 flex-1">
        <button type="button" disabled={!onOpen} onClick={onOpen} aria-describedby={amount ? id : undefined}
          className="block w-full text-left after:absolute after:inset-0 after:rounded-lg disabled:opacity-70">
          <span className="block truncate font-medium">{title}</span>
          {happenedAt && <span className="sr-only">{day}{suffix}</span>}
        </button>
        {happenedAt && (
          <span className="mt-1 block truncate text-xs text-muted-foreground [&>button]:relative">
            <TransactionDateButton day={day} onAddForDate={onAddForDate}>{day}</TransactionDateButton>
            {suffix}
          </span>
        )}
      </span>
      {amount && <span id={id}>{amount}</span>}
      {onOpen && <ChevronRight aria-hidden size={15} className="shrink-0 text-muted-foreground" />}
    </div>
  )
}

export function OriginalTransactionLink({ receipt, onOpen, hideAmounts, onAddForDate }: LinkActions & {
  receipt: WorkspaceTransaction
}) {
  const t = useT()
  const id = receipt.financial_details?.original_transaction_id
  const original = settlementOriginal(receipt)
  return (
    <SettlementLink original className="bg-muted/60 text-xs hover:bg-muted"
      onOpen={id ? () => onOpen({ id, kind: 'expense' }) : undefined}
      title={[t(id ? 'settlementView.original' : 'settlementView.unavailable'), original?.category_name].filter(Boolean).join(' · ')}
      happenedAt={original?.happened_at} details={[original?.account_name, original?.note].filter(Boolean).join(' · ')}
      onAddForDate={onAddForDate}
      amount={original && (hideAmounts ? '••••••' : <Amount value={-original.amount} currency={original.currency_code}
        showCurrency={!!original.currency_code} compact={false} size="sm" tone="negative" />)} />
  )
}

export function ReimbursementList({ members, onOpen, hideAmounts, onAddForDate }: LinkActions & {
  members: WorkspaceTransaction[]
}) {
  const t = useT()
  const first = members[0]
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/20 px-5 py-4">
        <span className="text-sm">
          {t('settlementView.group', { count: members.length })}
          <span className="mt-1 block text-xs text-muted-foreground">{first.ledger_name}</span>
        </span>
        {hideAmounts ? '••••••' : <Amount currency={first.currency_code} showCurrency={!!first.currency_code}
          tone="reimbursement_receipt" value={reimbursementAmount(members)} compact={false} size="2xl" bold />}
      </div>
      <ol className="min-h-0 divide-y overflow-auto overscroll-contain px-4">
        {members.map(receipt => {
          const originalId = receipt.financial_details?.original_transaction_id
          return (
            <li key={receipt.id} className="py-3">
              <SettlementLink className="text-sm hover:bg-accent/40"
                onOpen={originalId ? () => onOpen({ id: receipt.id, originalId, kind: 'reimbursement_receipt' }) : undefined}
                title={[settlementOriginal(receipt)?.category_name || t('settlementView.receipt'), receipt.note].filter(Boolean).join(' · ')}
                happenedAt={receipt.happened_at} details={receipt.account_name} onAddForDate={onAddForDate}
                amount={hideAmounts ? '••••••' : <Amount value={receipt.amount} currency={receipt.currency_code} showCurrency={!!receipt.currency_code}
                  compact={false} tone="reimbursement_receipt" sign="always" bold />} />
              <OriginalTransactionLink hideAmounts={hideAmounts} receipt={receipt} onOpen={onOpen} onAddForDate={onAddForDate} />
            </li>
          )
        })}
      </ol>
    </>
  )
}

export function SettlementRecords({ original, summary, onOpen, hideAmounts, onAddForDate }: LinkActions & {
  original: WorkspaceTransaction
  summary: SettlementSummary
}) {
  const t = useT()
  const money = (minor: number) => hideAmounts ? '••••••' : (minor / 100).toFixed(2)
  const refund = summary.receipts.reduce((sum, row) => sum + (row.kind === 'refund' ? row.received_minor : 0), 0)
  return (
    <div className="grid gap-2 text-sm">
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {refund > 0 && <span>{t(fullRefund(original, refund) ? 'settlementView.fullRefund' : 'settlementView.refunded')} {money(refund)}</span>}
        {(summary.reimbursable || summary.received_minor > refund) && (
          <span>{t('settlementView.reimbursed')}{' '}
            <span className={hideAmounts ? undefined : TRANSACTION_AMOUNT_CLASS.reimbursement_receipt}>
              {money(summary.received_minor - refund)}
            </span>
          </span>
        )}
        <span>{t('recording.remaining')} {money(summary.remaining_minor)}</span>
        {summary.excess_minor > 0 && <span>{t('recording.excess')} {money(summary.excess_minor)}</span>}
      </div>
      {summary.receipts.map(receipt => (
        <SettlementLink key={receipt.id} className="bg-muted/60 hover:bg-muted"
          onOpen={() => onOpen({ id: receipt.id, originalId: original.id, kind: receipt.kind })}
          title={t(receipt.kind === 'refund' ? 'settlementView.refund' : 'settlementView.receipt')}
          happenedAt={receipt.happened_at} onAddForDate={onAddForDate}
          amount={hideAmounts ? '••••••' : <Amount value={receipt.received_minor / 100} currency={original.currency_code}
            compact={false} tone={receipt.kind} sign="always" showCurrency={!!original.currency_code} />} />
      ))}
    </div>
  )
}
