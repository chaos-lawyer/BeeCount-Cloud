import { useT } from '@beecount/ui'
import type { ReadTransaction } from '@beecount/api-client'

export function TransactionTable({ rows, currency, selectionMode, selectedIds, onToggleSelect, onSelect }: {
  rows: ReadTransaction[]; currency: string; selectionMode: boolean; selectedIds?: Set<string>
  onToggleSelect?: (row: ReadTransaction, event: React.MouseEvent) => void; onSelect?: (row: ReadTransaction) => void
}) {
  const t = useT()
  return <div className="hidden overflow-x-auto md:block">
    <table className="w-full whitespace-nowrap text-left text-xs">
      <thead className="bg-muted/50 text-muted-foreground"><tr>
        {['time', 'category', 'account', 'note', 'amount'].map(field =>
          <th key={field} scope="col" className="px-3 py-2 font-medium last:text-right">{t('transactions.table.' + field)}</th>)}
      </tr></thead>
      <tbody className="divide-y">
        {rows.map(row => {
          const details = row.financial_details
          const code = row.currency_code || currency
          const fee = details?.fee_minor || 0
          const selected = selectedIds?.has(row.id)
          const account = row.tx_type === 'transfer'
            ? [row.from_account_name || '—', row.to_account_name || '—'].join(' → ') : row.account_name
          const category = details?.splits?.map(p => p.category_name).join(' + ') || row.category_name || t('enum.txType.' + row.tx_type)
          const status = details?.settlement_kind === 'refund' ? t('settlementView.refund')
            : details?.settlement_kind ? t('settlementView.receipt')
            : details?.reimbursable && !details.reimbursement_closed ? t('recording.pendingReimbursement')
            : row.exclude_from_stats ? t('txFlagExcludeFromStats') : ''
          const activate = (event: React.MouseEvent) => selectionMode ? onToggleSelect?.(row, event) : onSelect?.(row)
          return <tr key={row.id} className={`cursor-pointer hover:bg-muted/40 ${selected ? 'bg-primary/10' : ''}`}
            onClick={activate}>
            <td className="px-3 py-2 tabular-nums">
              <button type="button" className="underline-offset-2 hover:underline" aria-pressed={selectionMode ? !!selected : undefined}>
                {selectionMode && (selected ? '☑ ' : '☐ ')}
                {new Date(row.happened_at).toLocaleDateString()}
              </button>
            </td>
            <td className="max-w-48 truncate px-3 py-2" title={category}>{category}
              {status && <span className="ml-1 text-muted-foreground">· {status}</span>}</td>
            <td className="max-w-52 truncate px-3 py-2" title={account || ''}>{account || '—'}</td>
            <td className="max-w-64 truncate px-3 py-2" title={row.note || ''}>{row.note}
              <span className="ml-1 text-muted-foreground">{row.tags_list?.map(tag => '#' + tag).join(' ')}</span></td>
            <td className="px-3 py-2 text-right font-medium tabular-nums">
              {row.tx_type === 'income' ? '+' : row.tx_type === 'expense' ? '−' : '⇄ '}{code} {row.amount.toFixed(2)}
              {fee > 0 && <div>{t('recording.fee')} −{code} {(fee / 100).toFixed(2)}</div>}
              {code !== currency && <div className="text-muted-foreground">{row.native_amount == null
                ? t('calendar.pending', { count: 1 }) : `≈ ${currency} ${row.native_amount.toFixed(2)}`}</div>}
            </td>
          </tr>
        })}
      </tbody>
    </table>
  </div>
}
