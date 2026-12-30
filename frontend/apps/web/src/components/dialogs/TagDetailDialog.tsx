import { useMemo } from 'react'
import type { AttachmentRef, ReadLedger, ReadTag, WorkspaceTag, WorkspaceTransaction } from '@beecount/api-client'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  useT
} from '@beecount/ui'
import { TransactionList, useDialogAmounts } from '@beecount/web-features'

import { useAuth } from '../../context/AuthContext'
import { useShowTransactionTime } from '../../hooks/useShowTransactionTime'
import { dispatchOpenDetailTx, type DetailScope } from '../../lib/txDialogEvents'
import { useAmountVisibility } from '../AmountVisibility'
import { DetailScopeToggle } from './DetailScopeToggle'

interface TagStats {
  count: number
  income: number
  expense: number
}

interface Props {
  onAddForDate?: (day: string) => void
  tag: ReadTag | null
  currency: string
  ledgers: ReadLedger[]
  scope: DetailScope
  onScopeChange: (next: DetailScope) => void
  transactions: WorkspaceTransaction[]
  total: number
  offset: number
  loading: boolean
  tags: WorkspaceTag[]
  tagStatsById: Record<string, TagStats>
  onClose: () => void
  onLoadMore: (tagSyncId: string, offset: number) => void
  onPreviewAttachment?: (refs: AttachmentRef[], startIndex: number) => Promise<void>
  resolveAttachmentPreviewUrl?: (att: AttachmentRef) => Promise<string | null>
}

/** 点标签卡片弹出的详情:顶部标签色块 + 统计摘要 + 该标签下交易列表(无限加载)。 */
export function TagDetailDialog({
  tag,
  currency,
  ledgers,
  scope,
  onScopeChange,
  transactions,
  total,
  offset,
  loading,
  tags,
  tagStatsById,
  onClose,
  onLoadMore,
  onAddForDate,
  onPreviewAttachment,
  resolveAttachmentPreviewUrl,
}: Props) {
  const t = useT()
  const { profileMe } = useAuth()
  const [hideAmounts] = useAmountVisibility()
  const { masked, toggle } = useDialogAmounts(hideAmounts, Boolean(tag))
  const ledgerCurrencies = useMemo(
    () => new Map(ledgers.map(book => [book.ledger_id, book.currency])), [ledgers],
  )
  const noteDisplayMode = profileMe?.appearance?.note_display_mode ?? 'category'
  const showTransactionTime = useShowTransactionTime()
  const stats = tag ? tagStatsById[tag.id] : null
  return (
    <Dialog open={Boolean(tag)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[85vh] max-w-[760px] flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="flex flex-row flex-wrap items-center justify-between gap-2 border-b border-border/60 py-4 pl-5 pr-12">
          <DialogTitle className="flex min-w-0 items-center gap-2">
            {toggle}
            <span
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-xs font-bold text-white"
              style={{ background: tag?.color || '#94a3b8' }}
            >
              #
            </span>
            <span className="truncate">{tag?.name || ''}</span>
          </DialogTitle>
          <DetailScopeToggle value={scope} onChange={onScopeChange} className="shrink-0" />
        </DialogHeader>
        {tag ? (
          <div className="flex min-h-0 flex-1 flex-col">
            {stats ? (
              <div className="grid grid-cols-3 gap-3 border-b border-border/60 bg-muted/20 px-6 py-4 text-center">
                <StatCell label={t('detail.stats.txCount')} value={stats.count} bold />
                <StatCell
                  label={t('detail.stats.accumExpense')}
                  masked={masked}
                  value={stats.expense}
                  tone="expense"
                />
                <StatCell
                  label={t('detail.stats.accumIncome')}
                  masked={masked}
                  value={stats.income}
                  tone="income"
                />
              </div>
            ) : null}

            <div className="min-h-0 flex-1 overflow-y-auto bg-background">
              <TransactionList
                onAddForDate={onAddForDate}
                items={transactions}
                dayCards={{ currency }}
                ledgerCurrencyFor={row => ledgerCurrencies.get(row.ledger_id ?? '') ?? currency}
                hideAmounts={masked}
                onSelect={(row) => dispatchOpenDetailTx(row as WorkspaceTransaction)}
                tags={tags}
                variant="compact"
                loading={loading}
                hasMore={transactions.length < total}
                onLoadMore={() => {
                  if (!loading) onLoadMore(tag.id, offset)
                }}
                onPreviewAttachment={onPreviewAttachment as never}
                resolveAttachmentPreviewUrl={resolveAttachmentPreviewUrl as never}
                emptyTitle={t('transactions.empty.forTag.title')}
                emptyDescription={t('transactions.empty.forTag.desc')}
                showLedger={scope === 'all'}
                noteDisplayMode={noteDisplayMode}
                showTransactionTime={showTransactionTime}
              />
            </div>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

function StatCell({
  label,
  value,
  tone,
  bold,
  masked,
}: {
  label: string
  value: number
  tone?: 'income' | 'expense'
  bold?: boolean
  masked?: boolean
}) {
  const colorClass = masked ? '' :
    tone === 'income' ? 'text-income' : tone === 'expense' ? 'text-expense' : ''
  return (
    <div>
      <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
        {label}
      </div>
      <div
        className={`mt-0.5 font-mono ${bold ? 'text-xl' : 'text-base'} font-bold tabular-nums ${colorClass}`}
      >
        {masked ? '••••••' : bold
          ? value
          : value.toLocaleString(undefined, {
              minimumFractionDigits: 2,
              maximumFractionDigits: 2
            })}
      </div>
    </div>
  )
}
