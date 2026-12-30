import { useMemo } from 'react'
import { ArrowDown, ArrowLeftRight, ArrowUp, ArrowUpDown, Check, Ellipsis, Files, Minus, Paperclip } from 'lucide-react'

import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, useLocale, useT } from '@beecount/ui'
import type { ReadCategory, ReadTransaction } from '@beecount/api-client'
import { formatTransactionTime } from '../lib/transactionTime'
import { fullRefund, reimbursementAmount, settlementOriginal, settlementTitle } from '../lib/transactionSettlements'
import { CategoryIcon } from './CategoryIcon'
import { pendingReimbursement, TransactionAccount, transactionAmountClass } from './TransactionPresentation'
import { canCopyTransaction } from '../lib/transactionEditor'
import { useDayHeading } from './TransactionDayCards'
import { rowTimestamp } from './TransactionDateButton'
import { transactionDays } from '../lib/transactionDays'
import { CreatorEditorChip } from './TransactionRow'

export type AmountOrder = 'none' | 'ascending' | 'descending'

export interface TableView {
  dense?: boolean
  order?: AmountOrder
  onSort?: () => void
  onToggleAll?: () => void
  selectionDisabled?: boolean
  /** The first and last dates may continue off the loaded page. */
  dayRange?: { previous: boolean; next: boolean }
}

interface Props extends TableView {
  rows: ReadTransaction[]
  currency: string
  categories?: ReadCategory[]
  iconPreviewUrlByFileId?: Record<string, string>
  selectionMode: boolean
  selectedIds?: Set<string>
  onToggleSelect?: (row: ReadTransaction, event: React.MouseEvent) => void
  onSelect?: (row: ReadTransaction) => void
  onAddForDate?: (day: string) => void
  actions?: {
    canManage: (row: ReadTransaction) => boolean
    edit: (row: ReadTransaction) => void
    copy: (row: ReadTransaction) => void
    remove: (row: ReadTransaction) => void
  }
  showTransactionTime?: boolean
  showCreator?: boolean
  currentUserId?: string | null
  hideAmounts?: boolean
}

/** A grouped receipt carries the first member's ID and amount, not the aggregate. */
function monetaryValues(row: ReadTransaction, currency: string) {
  const members = row.reimbursement_group
  const code = row.currency_code?.toUpperCase() || currency
  const amount = members?.length ? reimbursementAmount(members) : row.amount
  const converted = code === currency ? amount : !members?.length ? row.native_amount :
    members.every(member => member.native_amount != null)
      ? members.reduce((sum, member) => sum + Math.round(member.native_amount! * 100), 0) / 100
      : null
  return { code, amount, converted }
}

/** Keep the server's order on ties and put pending conversions last in either direction. */
export function orderTransactionPage(rows: ReadTransaction[], currency: string, order: AmountOrder) {
  if (order === 'none') return rows
  return rows.map(row => ({ row, value: monetaryValues(row, currency).converted }))
    .sort((a, b) => a.value == null || b.value == null
      ? Number(a.value == null) - Number(b.value == null)
      : order === 'ascending' ? a.value - b.value : b.value - a.value)
    .map(item => item.row)
}

function TransactionState({ row }: { row: ReadTransaction }) {
  const t = useT()
  const details = row.financial_details
  const refunded = row.settlement_totals?.refund_minor || 0
  const received = row.settlement_totals?.reimbursement_minor || 0
  const pending = pendingReimbursement(row)
  const label = details?.settlement_kind === 'refund' ? t('settlementView.refund')
    : details?.settlement_kind === 'reimbursement_receipt' ? t('settlementView.receipt')
    : pending ? t('recording.pendingReimbursement')
    : received > 0 ? t('settlementView.reimbursed')
    : refunded > 0 ? t(fullRefund(row, refunded) ? 'settlementView.fullRefund' : 'settlementView.refunded')
    : row.exclude_from_stats ? t('txFlagExcludeFromStats') : ''
  if (!label) return <span className="text-muted-foreground">—</span>
  return <span title={label} className={'inline-block max-w-full truncate rounded-lg px-2 py-1 align-middle text-xs ' +
    (pending ? 'bg-amber-100/70 text-amber-900 dark:bg-amber-900/30 dark:text-amber-200'
      : row.exclude_from_stats && !details?.settlement_kind ? 'bg-muted text-muted-foreground'
      : 'bg-teal-100/70 text-teal-800 dark:bg-teal-900/30 dark:text-teal-200')}>
    {label}
  </span>
}

function SelectBox({ label, checked, disabled, onClick }: {
  label: string; checked: boolean | 'mixed'; disabled?: boolean; onClick: React.MouseEventHandler
}) {
  return <button type="button" role="checkbox" aria-checked={checked} aria-label={label} title={label}
    disabled={disabled} onClick={event => { event.stopPropagation(); onClick(event) }}
    className="inline-flex h-9 w-9 items-center justify-center rounded-md hover:bg-muted disabled:opacity-50">
    <span className={'grid h-4 w-4 place-items-center rounded border ' +
      (checked ? 'border-primary bg-primary text-primary-foreground' : 'border-muted-foreground/70 bg-card')}>
      {checked === 'mixed' ? <Minus size={14} /> : checked && <Check size={14} />}
    </span>
  </button>
}

export function TransactionTable({
  rows, currency, categories, iconPreviewUrlByFileId, selectionMode, selectedIds, onToggleSelect, onSelect,
  order = 'none', onSort, onToggleAll, selectionDisabled, dense, showTransactionTime = true,
  showCreator, currentUserId, hideAmounts, dayRange, actions, onAddForDate,
}: Props) {
  const t = useT()
  const { locale } = useLocale()
  const format = useMemo(() => new Intl.NumberFormat(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format, [locale])
  const byId = useMemo(() => new Map(categories?.map(c => [c.id, c])), [categories])
  const byName = useMemo(() => new Map(categories?.map(c => [c.kind + ':' + c.name, c])), [categories])
  const selectedCount = rows.filter(row => selectedIds?.has(row.id)).length
  const all = !!rows.length && selectedCount === rows.length
  const heading = t('transactions.table.amount') + ' (' + currency + ')'
  const addForDate = selectionMode ? undefined : onAddForDate
  const headingForDay = useDayHeading(addForDate)
  const byDay = !!dayRange && order === 'none'
  const showDateColumn = !byDay || showTransactionTime
  const groups = useMemo(() => byDay ? transactionDays(rows) : [['', rows] as const], [byDay, rows])
  const columnCount = 4 + Number(showDateColumn) + Number(!!onToggleSelect) + Number(!!onSelect)
  const SortIcon = order === 'none' ? ArrowUpDown : order === 'ascending' ? ArrowUp : ArrowDown

  return <div className="hidden overflow-x-auto md:block">
    <table className="w-full min-w-[720px] table-fixed text-left text-sm">
      <colgroup>
        {onToggleSelect && <col className="w-12" />}
        <col className="w-[21%]" />
        {showDateColumn && <col className={byDay ? 'w-[13%]' : showTransactionTime ? 'w-[22%]' : 'w-[16%]'} />}
        <col /><col className="w-[14%]" /><col className="w-[22%]" />
        {onSelect && <col className="w-12" />}
      </colgroup>
      <thead className="border-y border-border/70 bg-muted/40 text-[13px] text-muted-foreground">
        <tr className="h-10 [&>th]:px-2 [&>th]:font-medium [&>th:first-child]:pl-4">
          {onToggleSelect && <th scope="col" className="!pl-2">
            {onToggleAll && <SelectBox label={t(all ? 'txBatch.deselectAllVisible' : 'txBatch.selectAllVisible')}
              checked={all || (selectedCount ? 'mixed' : false)} disabled={selectionDisabled} onClick={onToggleAll} />}
          </th>}
          {['category','time','note','status'].filter(field => field !== 'time' || showDateColumn).map(field =>
            <th key={field} scope="col" className="truncate">{t('transactions.table.' + field)}</th>)}
          <th scope="col" aria-sort={onSort ? order : undefined} className="text-right">
            {onSort ? <button type="button" onClick={onSort} title={t('txViews.sortPage')}
              aria-label={t('txViews.sortPage')} className="inline-flex min-h-9 max-w-full items-center gap-1 hover:text-foreground">
              <span className="truncate">{heading}</span><SortIcon className="shrink-0" size={15} />
            </button> : heading}
          </th>
          {onSelect && <th scope="col"><span className="sr-only">{t('transactions.table.ops')}</span></th>}
        </tr>
      </thead>
      {groups.map(([key, items], index) => {
        const partial = (index === 0 && dayRange?.previous) || (index === groups.length - 1 && dayRange?.next)
        return (
          <tbody key={key} className="divide-y divide-border/60">
            {byDay && <tr data-transaction-day={key}>
              <th scope="rowgroup" colSpan={columnCount} className="border-y bg-background/80 px-5 text-left font-normal">
                <div className="flex min-h-10 flex-wrap items-center gap-2 py-1.5">
                  {headingForDay(key, items, {currency}, !hideAmounts && !partial)}
                </div>
              </th>
            </tr>}
            {items.map(row => {
              const details = row.financial_details
              const members = row.reimbursement_group
              const { code, amount, converted } = monetaryValues(row, currency)
              const selected = !!selectedIds?.has(row.id)
              const category = settlementTitle(row, t) || details?.splits?.map(p => p.category_name).join(' + ') ||
                row.category_name || t('enum.txType.' + row.tx_type)
              const original = settlementOriginal(row)
              const entry = byId.get(row.category_id || '') || byName.get(original
                ? 'expense:' + original.category_name : row.category_kind + ':' + row.category_name)
              const note = members?.length ? '' : [row.note, ...(row.tags_list || []).map(tag => '#' + tag)].filter(Boolean).join(' ')
              const date = formatTransactionTime(row.happened_at, showTransactionTime ? 'datetime' : 'date')
              const color = transactionAmountClass(row, hideAmounts)
              const manageable = actions && !selectionMode && !members?.length && actions.canManage(row)
              const activate = (event: React.MouseEvent) => selectionMode && !members?.length
                ? onToggleSelect?.(row, event) : onSelect?.(row)
              return <tr key={JSON.stringify([row.ledger_id, row.id])} onClick={activate}
                className={'group cursor-pointer transition-colors hover:bg-muted/50 focus-within:bg-muted/40 [&>td]:px-2 [&>td]:py-1 [&>td:first-child]:pl-4 ' +
                  (dense ? 'h-[41px] ' : 'h-[50px] ') + (selected ? 'bg-primary/10' : '')}>
                {onToggleSelect && <td className="!py-0 !pl-2">
                  {!members?.length && <SelectBox checked={selected} disabled={selectionDisabled}
                    label={[t('txBatch.entryTooltip'), category, date, note].join(' ')} onClick={event => onToggleSelect(row, event)} />}
                </td>}
                <td title={category}>
                  <div className="flex items-center gap-2 font-medium">
                    <span aria-hidden className={'grid shrink-0 place-items-center rounded-[10px] bg-[color:color-mix(in_srgb,currentColor_10%,transparent)] ' +
                      (dense ? 'h-7 w-7 ' : 'h-8 w-8 ') + color}>
                      {members?.length ? <Files size={17} /> : row.tx_type === 'transfer' ? <ArrowLeftRight size={17} /> :
                        entry ? <CategoryIcon icon={entry.icon} iconType={entry.icon_type} iconCloudFileId={entry.icon_cloud_file_id}
                          iconPreviewUrlByFileId={iconPreviewUrlByFileId} fallbackLabel={entry.name} size={18} /> :
                          <span className="text-[13px]">{Array.from(category)[0]}</span>}
                    </span>
                    <span className="truncate">{category}</span>
                  </div>
                </td>
                {showDateColumn && <td className="truncate tabular-nums text-muted-foreground" title={date}>
                  {byDay ? formatTransactionTime(row.happened_at, 'time') : rowTimestamp(row.happened_at, date, addForDate)}
                </td>}
                <td title={note}><div className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                  <span className="truncate">{note || '—'}</span>
                  {!!row.attachments?.length && !members?.length && <Paperclip size={14} className="shrink-0" aria-label={t('transactions.table.attachments')} />}
                  {showCreator && !members?.length && <CreatorEditorChip row={row} currentUserId={currentUserId} t={t} />}
                </div></td>
                <td><TransactionState row={row} /></td>
                <td className="break-words text-right tabular-nums">
                  <span className={'text-[15px] font-semibold ' + color}>
                    {hideAmounts ? '••••••' : <>
                      {row.tx_type === 'income' ? '+' : row.tx_type === 'expense' ? '−' : '⇄ '}
                      {code !== currency && code + ' '}{format(amount)}
                    </>}
                  </span>
                  <TransactionAccount row={row} compact={dense} />
                  {!hideAmounts && <>
                    {!!details?.fee_minor && !members?.length && <div className="text-xs text-expense">
                      {t('recording.fee')} −{code} {format(details.fee_minor / 100)}
                    </div>}
                    {code !== currency && <div className="text-xs text-muted-foreground">{converted == null
                      ? t('transactions.unconverted') : '≈ ' + currency + ' ' + format(converted)}</div>}
                  </>}
                </td>
                {onSelect && <td className="!py-0">
                  {manageable ? <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button type="button" aria-label={t('transactions.table.ops') + ' ' + category + ' ' + date}
                        className="bc-row-actions inline-flex size-9 items-center justify-center rounded-lg transition-opacity hover:bg-muted data-[state=open]:!opacity-100"
                        onClick={event => event.stopPropagation()}><Ellipsis size={18} /></button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" onClick={event => event.stopPropagation()}>
                      <DropdownMenuItem onSelect={() => onSelect(row)}>{t('detail.transaction.title')}</DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => actions.edit(row)}>{t('common.edit')}</DropdownMenuItem>
                      {canCopyTransaction(row) &&
                        <DropdownMenuItem onSelect={() => actions.copy(row)}>{t('cmdk.ai.copy')}</DropdownMenuItem>}
                      <DropdownMenuItem className="text-destructive" onSelect={() => actions.remove(row)}>{t('common.delete')}</DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu> : <button type="button" aria-label={t('detail.transaction.title') + ' ' + category + ' ' + date}
                    className="inline-flex h-9 w-9 items-center justify-center rounded-lg hover:bg-muted"
                    onClick={event => { event.stopPropagation(); onSelect(row) }}><Ellipsis size={18} /></button>}
                </td>}
              </tr>
            })}
          </tbody>
        )
      })}
    </table>
  </div>
}
