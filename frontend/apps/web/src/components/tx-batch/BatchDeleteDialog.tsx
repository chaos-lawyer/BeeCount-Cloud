import { transactionAmountClass, TRANSACTION_AMOUNT_CLASS } from '@beecount/web-features'
import { useDialogAmounts } from './useDialogAmounts'
import type { ReadTransaction } from '@beecount/api-client'
import { selectionKind, selectionTotals } from '../../lib/transactionSelection'
import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  useT,
} from '@beecount/ui'
import { AlertTriangle, Loader2 } from 'lucide-react'

interface Props {
  hideAmounts: boolean
  open: boolean
  items: ReadTransaction[]
  hidden: number
  currency: string
  valid: boolean
  saving: boolean
  onConfirm: () => void
  onClose: () => void
}

/**
 * 批量删除二次确认 —— 强提示「永久删除」+ destructive 按钮。
 * 设计:.docs/web-tx-batch-actions.md §2.4(单笔删除也无 undo,这里跟随)。
 */
export function BatchDeleteDialog({
  hideAmounts,
  open,
  items,
  hidden,
  currency,
  valid,
  saving,
  onConfirm,
  onClose,
}: Props) {
  const t = useT()
  const { masked, toggle } = useDialogAmounts(hideAmounts, open)
  const count = items.length
  return (
    <Dialog open={open} onOpenChange={(v) => !v && !saving && onClose()}>
      <DialogContent className="max-w-md gap-0 p-0">
        <DialogHeader className="flex-row items-center gap-2 border-b border-border/60 px-6 py-4">
          <DialogTitle className="flex items-center gap-2 text-base">
            <AlertTriangle className="h-4 w-4 text-destructive" />
            {t('txBatch.confirm.title')}
          </DialogTitle>
          {toggle}
        </DialogHeader>
        <div className="px-6 py-5 text-sm">
          <p className="text-foreground">
            {t('txBatch.confirm.body', { count })}
          </p>
          {hidden > 0 && (
            <p className="mt-1 text-destructive">{t('txBatch.hidden', { visible: count - hidden, hidden })}</p>
          )}
          <div className="mt-2 flex flex-wrap gap-2 font-medium tabular-nums">
            {selectionTotals(items, currency).map(total => (
              <span key={total.kind + total.currency} className={masked ? undefined : {
                'enum.txType.income': TRANSACTION_AMOUNT_CLASS.income,
                'enum.txType.expense': TRANSACTION_AMOUNT_CLASS.expense,
                'enum.txType.transfer': TRANSACTION_AMOUNT_CLASS.transfer,
                'recording.repayment': TRANSACTION_AMOUNT_CLASS.transfer,
                'settlementView.receipt': TRANSACTION_AMOUNT_CLASS.reimbursement_receipt,
                'settlementView.refund': TRANSACTION_AMOUNT_CLASS.refund,
                'recording.fee': TRANSACTION_AMOUNT_CLASS.expense,
              }[total.kind]}>
                {t(total.kind)} {total.currency} {masked ? '••••••' : (total.minor / 100).toFixed(2)}
              </span>
            ))}
          </div>
          <ul className="mt-3 max-h-[35vh] divide-y overflow-y-auto text-xs">
            {items.map(row => (
              <li key={row.id} className="flex items-center justify-between gap-3 py-2">
                <span className="min-w-0 break-words">
                  {row.note || row.category_name || t(selectionKind(row))}
                  <span className="block text-muted-foreground">
                    {new Date(row.happened_at).toLocaleString()} · {row.account_name || [row.from_account_name, row.to_account_name].filter(Boolean).join(' → ')}
                  </span>
                </span>
                <span className={`shrink-0 text-right tabular-nums ${transactionAmountClass(row, masked)}`}>
                  {t(selectionKind(row))} {row.currency_code || currency} {masked ? '••••••' : row.amount.toFixed(2)}
                  {!!row.financial_details?.fee_minor && <span className={masked ? 'block' : 'block text-expense'}>
                    {t('recording.fee')} {masked ? '••••••' : (row.financial_details.fee_minor / 100).toFixed(2)}
                  </span>}
                </span>
              </li>
            ))}
          </ul>
          {!valid && <p role="alert" className="mt-2 text-destructive">{t('txBatch.changed')}</p>}
          <p className="mt-3 text-xs text-destructive">
            {t('txBatch.confirm.cannotUndo')}
          </p>
        </div>
        <DialogFooter className="border-t border-border/60 bg-muted/20 px-6 py-3">
          <Button
            variant="outline"
            size="sm"
            onClick={onClose}
            disabled={saving}
          >
            {t('common.cancel')}
          </Button>
          <Button
            size="sm"
            variant="destructive"
            onClick={onConfirm}
            disabled={saving || !valid}
          >
            {saving ? <Loader2 className="mr-1 h-3 w-3 animate-spin" /> : null}
            {t('txBatch.confirm.delete', { count })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
