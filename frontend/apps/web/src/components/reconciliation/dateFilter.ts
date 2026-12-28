import type { StatementLine, StatementSummary } from '@beecount/api-client'

export type DateRange = { from: string; to: string; fromTime: string; toTime: string }
export const emptyRange: DateRange = { from: '', to: '', fromTime: '', toTime: '' }
export type DateOrder = 'asc' | 'desc'
export type InboxDate = 'period_end' | 'uploaded_at'
export type LineDate = 'date' | 'posted'

function seconds(time: string) {
  return time.length === 5 ? time + ':00' : time
}

function validDay(value: string) {
  if (!value) return true
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(value)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function invalidRange({ from, to, fromTime, toTime }: DateRange): boolean {
  const time = /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/
  if (!validDay(from) || !validDay(to)) return true
  if ((from && fromTime && !time.test(fromTime)) || (to && toTime && !time.test(toTime))) return true
  if (!from || !to) return false
  return from > to || (from === to && !!toTime && seconds(fromTime) > seconds(toTime))
}

// The API sends an ISO instant. A fixed UTC+8 offset keeps the bank day
// independent of the browser's time zone, including at local midnight.
export function importMinute(item: StatementSummary): string {
  const ms = Date.parse(item.uploaded_at)
  return Number.isFinite(ms) ? new Date(ms + 8 * 3_600_000).toISOString().slice(0, 16) : ''
}

function includes(day: string, { from, to, fromTime, toTime }: DateRange, time?: string) {
  if (!from && !to) return true
  if (!day || (from && day < from) || (to && day > to)) return false
  // Without a clock the whole day is eligible, even on a timed boundary.
  if (time && day === from && seconds(time) < seconds(fromTime)) return false
  if (time && day === to && toTime && seconds(time) > seconds(toTime)) return false
  return true
}

export function selectStatements(
  items: StatementSummary[], field: InboxDate, range: DateRange, order: DateOrder,
): StatementSummary[] {
  if (invalidRange(range)) return []
  const direction = order === 'asc' ? 1 : -1
  return items.filter(item => {
    if (field === 'period_end') return includes(item.period_end, range)
    const minute = importMinute(item)
    return includes(minute.slice(0, 10), range, minute.slice(11))
  }).sort((a, b) => {
    const byDay = field === 'period_end' ? a.period_end.localeCompare(b.period_end) : 0
    return direction * (byDay || Date.parse(a.uploaded_at) - Date.parse(b.uploaded_at))
  })
}

export function selectLines(
  items: StatementLine[], field: LineDate, range: DateRange, order: DateOrder,
): StatementLine[] {
  if (invalidRange(range)) return []
  const day = (line: StatementLine) => line[field] || line.posted
  const clock = (line: StatementLine) => field === 'date' ? line.time || undefined : undefined
  const sortTime = (line: StatementLine) => seconds(clock(line) || '00:00:00')
  const direction = order === 'asc' ? 1 : -1
  return items.filter(line => includes(day(line), range, clock(line)))
    .sort((a, b) => direction * (day(a).localeCompare(day(b)) || sortTime(a).localeCompare(sortTime(b))))
}
