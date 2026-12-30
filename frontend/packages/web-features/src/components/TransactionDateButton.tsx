import type { ReactNode } from 'react'
import { Plus } from 'lucide-react'
import { useT } from '@beecount/ui'
import { isoToDatetimeLocal, transactionTimeForDay } from '../lib/transactionTime'

interface Props {
  /** Local calendar day (YYYY-MM-DD). */
  day: string
  onAddForDate?: (day: string) => void
  children: ReactNode
  className?: string
  showPlus?: boolean
}

export function TransactionDateButton({ day, onAddForDate, children, className, showPlus }: Props) {
  const t = useT()
  if (!onAddForDate || !transactionTimeForDay(day)) {
    return className ? <span className={className}>{children}</span> : <>{children}</>
  }
  const label = t('transactions.addForDate', { date: day })
  return (
    <button type="button" title={label} aria-label={label}
      className={`rounded-sm underline-offset-4 hover:text-primary hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary ${className || ''}`}
      onClick={event => {
        event.stopPropagation()
        onAddForDate(day)
      }}>
      {children}
      {showPlus && <Plus size={14} aria-hidden className="self-center text-muted-foreground" />}
    </button>
  )
}

/** Only the date is a shortcut. Clicking the time keeps opening the transaction. */
export function rowTimestamp(iso: string, text: string, onAddForDate?: Props['onAddForDate']) {
  if (!onAddForDate) return text
  const day = isoToDatetimeLocal(iso).slice(0, 10)
  if (!day) return text
  return <>
    <TransactionDateButton day={day} onAddForDate={onAddForDate}>{day}</TransactionDateButton>
    {text.slice(day.length)}
  </>
}
