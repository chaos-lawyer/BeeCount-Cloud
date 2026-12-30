import { useMemo, type ReactNode } from 'react'
import type { ReadTransaction } from '@beecount/api-client'
import { useLocale } from '@beecount/ui'

import { transactionDayTotals, transactionDays, type TransactionDayOptions } from '../lib/transactionDays'
import { currencySymbol } from '../lib/currencies'
import { TRANSACTION_AMOUNT_CLASS } from './TransactionPresentation'
import { Amount } from './Amount'
import { TransactionDateButton } from './TransactionDateButton'

interface Props {
  items: ReadTransaction[]
  options: TransactionDayOptions
  onAddForDate?: (day: string) => void
  ledgerCurrencyFor?: (row: ReadTransaction) => string | undefined
  hideAmounts?: boolean
  hasMore: boolean
  renderRows: (rows: ReadTransaction[]) => ReactNode
}

// Compare civil dates, so daylight-saving changes never shift yesterday's label.
function civilDate(date: Date) {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())
}

const dayLabels = {
  expense: 'calendar.expense',
  advance: 'txViews.pending',
  income: 'calendar.income',
  reimbursement_receipt: 'settlementView.receipt',
} as const

export function TransactionDayAmounts({ rows, options, ledgerCurrencyFor, reimbursementsOnly }: {
  rows: ReadTransaction[]
  options: TransactionDayOptions
  ledgerCurrencyFor?: Props['ledgerCurrencyFor']
  reimbursementsOnly?: boolean
}) {
  const { t, locale } = useLocale()
  const totals = transactionDayTotals(rows, options, ledgerCurrencyFor)
  const kinds = reimbursementsOnly ? ['advance', 'reimbursement_receipt'] as const
    : ['expense', 'advance', 'income', 'reimbursement_receipt'] as const
  const items = [...totals].flatMap(([code, values]) => kinds.filter(kind => values[kind] !== 0).map(kind => (
    <span key={code + kind} className={`min-w-0 break-words ${TRANSACTION_AMOUNT_CLASS[kind]}`}>
      {t(dayLabels[kind])} {code && currencySymbol(code, locale)}
      <Amount value={values[kind] / 100} size="sm" compact={false} tone="inherit" />
    </span>
  )))
  if (!items.length) return null
  return (
    <div className={`flex min-w-0 flex-wrap gap-x-2 gap-y-1 text-xs ${reimbursementsOnly ? 'mt-2' : 'ml-auto justify-end'}`}>
      {items}
    </div>
  )
}

/** Share date labels and per-currency subtotals between tables and detail cards. */
export function useDayHeading(onAddForDate?: Props['onAddForDate']) {
  const { t, locale } = useLocale()
  const now = new Date()
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short' })
  const monthDay = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' })

  return (key: string, rows: ReadTransaction[], options: TransactionDayOptions,
    showTotals: boolean, ledgerCurrencyFor?: Props['ledgerCurrencyFor']) => {
    const day = new Date(rows[0].happened_at)
    const distance = (civilDate(day) - civilDate(now)) / 86_400_000
    const label = !key ? t('common.unknown') : Math.abs(distance) <= 2
      ? relative.format(distance, 'day') : weekday.format(day)
    return <>
      <h3 className="text-sm font-semibold">
        <TransactionDateButton showPlus day={key} onAddForDate={onAddForDate} className="flex min-h-7 items-baseline gap-1.5 py-1">
          {label}
          {key && <time dateTime={key} className="text-xs font-normal tabular-nums text-muted-foreground">
            {day.getFullYear() === now.getFullYear() ? monthDay.format(day) : key}
          </time>}
        </TransactionDateButton>
      </h3>
      {showTotals && <TransactionDayAmounts rows={rows} options={options} ledgerCurrencyFor={ledgerCurrencyFor} />}
    </>
  }
}

export function TransactionDayCards({ items, options, ledgerCurrencyFor, hideAmounts, hasMore, renderRows, onAddForDate }: Props) {
  const heading = useDayHeading(onAddForDate)
  const days = useMemo(() => transactionDays(items), [items])
  return (
    <div className="space-y-3 p-2.5 sm:p-4">
      {days.map(([key, rows], index) => {
        // A page boundary may cut either edge. Detail dialogs only append older rows.
        const partial = (index === 0 && options.dayRange?.previous) ||
          (index === days.length - 1 && (hasMore || options.dayRange?.next))
        return (
          <section key={key} data-transaction-day={key}
            className="overflow-hidden rounded-[14px] bg-card">
            <header className="flex min-h-11 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border/70 px-3 py-2 sm:px-4">
              {heading(key, rows, options, !hideAmounts && !partial, ledgerCurrencyFor)}
            </header>
            {renderRows(rows)}
          </section>
        )
      })}
    </div>
  )
}
