import type { SettlementSummary, WorkspaceTransaction } from '@beecount/api-client'
import { useT } from '@beecount/ui'
import { Amount, formatTransactionTime, fullRefund, reimbursementAmount, settlementOriginal, TRANSACTION_AMOUNT_CLASS } from '@beecount/web-features'
import { ChevronRight, CornerDownRight } from 'lucide-react'

import type { SettlementTarget } from '../../lib/settlementNavigation'

export type OpenSettlement = (target: SettlementTarget) => void

export function OriginalTransactionLink({ receipt, onOpen, hideAmounts }: {
  hideAmounts?: boolean
  receipt: WorkspaceTransaction
  onOpen: OpenSettlement
}) {
  const t = useT()
  const id = receipt.financial_details?.original_transaction_id
  const original = settlementOriginal(receipt)
  return (
    <button type="button" disabled={!id} onClick={() => id && onOpen({ id, kind: 'expense' })}
      className="flex w-full items-center gap-2 rounded-lg bg-muted/60 px-3 py-2 text-left text-xs transition-colors hover:bg-muted disabled:opacity-70">
      <CornerDownRight size={15} aria-hidden className="shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">
          {id ? t('settlementView.original') : t('settlementView.unavailable')}
          {original?.category_name && ' · ' + original.category_name}
        </span>
        {original && (
          <span className="mt-1 block truncate text-muted-foreground">
            {[formatTransactionTime(original.happened_at, 'date'), original.account_name, original.note]
              .filter(Boolean).join(' · ')}
          </span>
        )}
      </span>
      {original && (hideAmounts ? '••••••' : <Amount value={-original.amount} currency={original.currency_code}
        showCurrency={!!original.currency_code} compact={false} size="sm" tone="negative" />)}
      {id && <ChevronRight aria-hidden size={14} className="shrink-0 text-muted-foreground" />}
    </button>
  )
}

export function ReimbursementList({ members, onOpen, hideAmounts }: {
  hideAmounts?: boolean
  members: WorkspaceTransaction[]
  onOpen: OpenSettlement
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
              <button type="button" disabled={!originalId}
                onClick={() => originalId && onOpen({ id: receipt.id, originalId, kind: 'reimbursement_receipt' })}
                className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left transition-colors hover:bg-accent/40">
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">
                    {settlementOriginal(receipt)?.category_name || t('settlementView.receipt')}
                    {receipt.note && ' · ' + receipt.note}
                  </span>
                  <span className="mt-1 block truncate text-xs text-muted-foreground">
                    {[formatTransactionTime(receipt.happened_at, 'datetime'), receipt.account_name]
                      .filter(Boolean).join(' · ')}
                  </span>
                </span>
                {hideAmounts ? '••••••' : <Amount value={receipt.amount} currency={receipt.currency_code} showCurrency={!!receipt.currency_code}
                  compact={false} tone="reimbursement_receipt" sign="always" bold />}
                <ChevronRight aria-hidden size={15} className="shrink-0 text-muted-foreground" />
              </button>
              <OriginalTransactionLink hideAmounts={hideAmounts} receipt={receipt} onOpen={onOpen} />
            </li>
          )
        })}
      </ol>
    </>
  )
}

export function SettlementRecords({ original, summary, onOpen, hideAmounts }: {
  hideAmounts?: boolean
  original: WorkspaceTransaction
  summary: SettlementSummary
  onOpen: OpenSettlement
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
        <button key={receipt.id} type="button"
          onClick={() => onOpen({ id: receipt.id, originalId: original.id, kind: receipt.kind })}
          className="flex items-center gap-2 rounded-lg bg-muted/60 px-3 py-2 text-left transition-colors hover:bg-muted">
          <span className="min-w-0 flex-1">
            {t(receipt.kind === 'refund' ? 'settlementView.refund' : 'settlementView.receipt')}
            <span className="mt-0.5 block text-xs text-muted-foreground">
              {formatTransactionTime(receipt.happened_at, 'datetime')}
            </span>
          </span>
          {hideAmounts ? '••••••' : <Amount value={receipt.received_minor / 100} currency={original.currency_code}
            compact={false} tone={receipt.kind} sign="always" showCurrency={!!original.currency_code} />}
          <ChevronRight aria-hidden size={15} className="shrink-0 text-muted-foreground" />
        </button>
      ))}
    </div>
  )
}
