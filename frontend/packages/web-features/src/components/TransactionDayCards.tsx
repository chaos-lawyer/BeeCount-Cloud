import { useMemo, type ReactNode } from 'react'
import type { ReadTransaction } from '@beecount/api-client'
import { useLocale } from '@beecount/ui'

import { transactionDayTotals, transactionDays, type TransactionDayOptions } from '../lib/transactionDays'
import { currencySymbol } from '../lib/currencies'
import { Amount } from './Amount'

interface Props {
  items: ReadTransaction[]
  options: TransactionDayOptions
  ledgerCurrencyFor?: (row: ReadTransaction) => string | undefined
  hideAmounts?: boolean
  hasMore: boolean
  renderRows: (rows: ReadTransaction[]) => ReactNode
}

// Compare civil dates, so daylight-saving changes never shift yesterday's label.
function civilDate(date: Date) {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())
}

export function TransactionDayCards({ items, options, ledgerCurrencyFor, hideAmounts, hasMore, renderRows }: Props) {
  const { t, locale } = useLocale()
  const days = useMemo(() => transactionDays(items), [items])
  const now = new Date()
  const relative = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  const weekday = new Intl.DateTimeFormat(locale, { weekday: 'short' })
  const monthDay = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric' })

  return (
    <div className="space-y-3 p-2.5 sm:p-4">
      {days.map(([key, rows], index) => {
        const day = new Date(rows[0].happened_at)
        const distance = (civilDate(day) - civilDate(now)) / 86_400_000
        const label = !key ? t('common.unknown') : Math.abs(distance) <= 2
          ? relative.format(distance, 'day') : weekday.format(day)
        // A page boundary can fall in the middle of a day. Wait for its last row.
        const complete = !hasMore || index < days.length - 1
        const totals = !hideAmounts && complete ? transactionDayTotals(rows, options, ledgerCurrencyFor) : null
        return (
          <section key={key} data-transaction-day={key}
            className="overflow-hidden rounded-xl border border-border/60 bg-card">
            <header className="flex min-h-11 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border/60 px-3 py-2">
              <h3 className="flex items-baseline gap-1.5 text-sm font-semibold">
                {label}
                {key && <time dateTime={key} className="text-xs font-normal tabular-nums text-muted-foreground">
                  {day.getFullYear() === now.getFullYear() ? monthDay.format(day) : key}
                </time>}
              </h3>
              {totals && totals.size > 0 && (
                <div className="ml-auto flex min-w-0 flex-wrap justify-end gap-x-2 gap-y-1 text-xs text-muted-foreground">
                  {[...totals].map(([code, values]) => (['expense', 'income'] as const).map((kind) => (
                    values[kind] !== 0 && (
                      <span key={code + kind} className="min-w-0 break-words">
                        {t('calendar.' + kind)} {code && currencySymbol(code, locale)}
                        <Amount value={values[kind] / 100} size="sm" compact={false} tone="inherit" />
                      </span>
                    )
                  )))}
                </div>
              )}
            </header>
            {renderRows(rows)}
          </section>
        )
      })}
    </div>
  )
}
