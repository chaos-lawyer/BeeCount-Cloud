import type { OccurrenceChange, RecurringRuleList, RecurringRuleRow } from '@beecount/api-client'
import { recurringCivilDate, recurringUtcDay } from './recurringPresentation'

export type RecurringNotice = {
  kind: 'confirm' | 'remind' | 'upcoming' | 'posted'
  row: RecurringRuleRow
  dueAt: string
}

const priority = { confirm: 0, remind: 1, posted: 2, upcoming: 3 }

export function noticesFor(list?: RecurringRuleList): RecurringNotice[] {
  if (!list?.occurrence_actions_supported || !list.server_now) return []
  const now = new Date(list.server_now)
  if (!Number.isFinite(+now)) return []
  const notices: RecurringNotice[] = []
  for (const row of list.items) {
    if (!row.can_edit || row.status === 'executing') continue
    const { rule, posted_notice_at } = row.data
    if (posted_notice_at) notices.push({ kind: 'posted', row, dueAt: posted_notice_at })
    if (row.status !== 'active' || !row.next_due_at) continue
    const dueAt = row.next_due_at
    const mode = rule.execution_mode ?? 'auto'
    const due = new Date(dueAt)
    if (due <= now) {
      if (mode !== 'auto') notices.push({ kind: mode, row, dueAt })
    } else if (rule.reminder_days != null) {
      // Advance reminders count calendar days in the rule's time zone, including 23/25-hour days.
      const today = recurringCivilDate(now, rule.time_zone)
      const dueDate = row.next_local?.slice(0, 10) || recurringCivilDate(due, rule.time_zone)
      if (+recurringUtcDay(dueDate) - +recurringUtcDay(today) <= rule.reminder_days * 86400000) {
        notices.push({ kind: 'upcoming', row, dueAt })
      }
    }
  }
  return notices.sort((a, b) => priority[a.kind] - priority[b.kind] || Date.parse(a.dueAt) - Date.parse(b.dueAt))
}

export function noticeId({ kind, row, dueAt }: RecurringNotice) {
  return [row.id, kind, dueAt].join('|')
}

// Always use the exact revision and timestamp reviewed by the user, never the next
// occurrence from a background refresh. A stale dialog must get a conflict.
export function occurrenceChange(notice: RecurringNotice, amount?: number): OccurrenceChange {
  const { row, dueAt, kind } = notice
  const base = { record_id: row.id, expected_revision: row.revision, due_at: dueAt, confirm: true as const }
  if (amount != null) {
    if (kind !== 'confirm' || !Number.isFinite(amount) || amount <= 0) throw new RangeError('Invalid confirmation')
    return {
      ...base,
      action: 'confirm_occurrence',
      ...(amount === row.data.rule.transaction.amount ? {} : { amount }),
    }
  }
  return { ...base, action: kind === 'posted' ? 'dismiss_notice' : 'skip_occurrence' }
}
