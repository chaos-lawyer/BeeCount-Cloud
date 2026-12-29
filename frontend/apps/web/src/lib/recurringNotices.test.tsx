import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { RecurringRuleList, RecurringRuleRow, RuleConfig } from '@beecount/api-client'
import { LocaleProvider } from '@beecount/ui'
import { RecurringOptions, recurringModeChange } from '../components/RecurringOptions'
import { dictionaries } from '../i18n'
import { noticeId, noticesFor, occurrenceChange } from './recurringNotices'

const dueAt = '2026-11-02T05:00:00+00:00'
const rule: RuleConfig = {
  name: 'Utilities', transaction: { amount: 64, tx_type: 'expense' },
  frequency: 'monthly', interval: 1, starts_at: '2026-11-02', enabled: true, time_zone: 'America/New_York',
}
function row(options: Partial<RuleConfig> = {}): RecurringRuleRow {
  return {
    id: 'rule', revision: 4, status: 'active', can_edit: true, next_due_at: dueAt,
    data: { rule: { ...rule, ...options }, executed_count: 0 },
  }
}
function list(...items: RecurringRuleRow[]): RecurringRuleList {
  return {
    items, time_zone: 'Asia/Shanghai', can_create: true, scheduler_enabled: true,
    server_now: dueAt, occurrence_actions_supported: true,
  }
}

describe('recurring bill reminders', () => {
  it('keeps legacy automatic schedules silent, and never exposes actions on an old server or to non-owners', () => {
    const item = row({execution_mode:'confirm'})
    expect(noticesFor(list(row()))).toEqual([])
    expect(noticesFor({...list(item), occurrence_actions_supported:undefined})).toEqual([])
    expect(noticesFor(list({...item, can_edit:false}, {...item, status:'executing'}, {...item, status:'paused'}))).toEqual([])
  })

  it('counts in local civil days over the 25-hour DST boundary and requires the exact server instant for confirmation', () => {
    const item = row({execution_mode:'confirm', reminder_days:1})
    const active = list(item)
    expect(noticesFor({...active,server_now:'2026-11-01T03:59:59Z'})).toEqual([])
    const [upcoming] = noticesFor({...active,server_now:'2026-11-01T04:00:00Z'})
    expect(upcoming.kind).toBe('upcoming')
    const [due] = noticesFor(active)
    expect(due.kind).toBe('confirm')
    expect(noticeId(upcoming)).not.toEqual(noticeId(due))
    expect(() => occurrenceChange(upcoming, 10)).toThrow()
  })

  it('lets users skip one cycle or change just the amount reviewed for this exact version', () => {
    const [due] = noticesFor(list(row({execution_mode:'confirm'})))
    expect(occurrenceChange(due, 71.28)).toEqual({
      action:'confirm_occurrence', record_id:'rule', expected_revision:4, confirm:true, due_at:dueAt, amount:71.28,
    })
    expect(occurrenceChange(due, 64)).not.toHaveProperty('amount')
    expect(occurrenceChange(due).action).toBe('skip_occurrence')
    for (const invalid of [0, -1, NaN, Infinity]) expect(() => occurrenceChange(due,invalid)).toThrow()
    expect(due.row.data.rule.transaction.amount).toBe(64)
  })

  it('does not post reminder-only bills and dismisses the actual posting even if the next bill is due', () => {
    const item = row({execution_mode:'remind'})
    const postedAt = '2026-10-02T04:00:00Z'
    item.data.posted_notice_at = postedAt
    const [due, posted] = noticesFor(list(item))
    expect(due.kind).toBe('remind')
    expect(occurrenceChange(due).action).toBe('skip_occurrence')
    expect(() => occurrenceChange(due, 10)).toThrow()
    expect(occurrenceChange(posted)).toMatchObject({action:'dismiss_notice', due_at:postedAt})
    expect(noticesFor(list({...item, status:'completed', next_due_at:null}))).toMatchObject([{kind:'posted', dueAt:postedAt}])
  })

  it('moves a same-day reminder to a post notification when switching to automatic posting', () => {
    expect(recurringModeChange('auto', 0)).toEqual({
      execution_mode:'auto', reminder_days:null, notify_after:true,
    })
    expect(recurringModeChange('auto', 3)).toEqual({execution_mode:'auto'})
    expect(recurringModeChange('auto', null)).toEqual({execution_mode:'auto'})
    expect(recurringModeChange('confirm', 0)).toEqual({execution_mode:'confirm'})
    expect(recurringModeChange('remind', 0)).toEqual({execution_mode:'remind', notify_after:false})
  })

  it('preserves the three modes, custom advance value and conditional post notification setting', () => {
    const render = (options: Partial<RuleConfig>) => renderToStaticMarkup(
      <LocaleProvider dictionaries={dictionaries}><RecurringOptions rule={{...rule,...options}} edit={() => {}} /></LocaleProvider>,
    )
    const automatic = render({})
    expect(automatic).toContain('Post automatically')
    expect(automatic).toContain('Notify after posting')
    expect(automatic).not.toContain('On the due date')
    expect(render({reminder_days:11})).toContain('min="1"')
    for (const mode of ['confirm', 'remind'] as const) {
      expect(render({execution_mode:mode, reminder_days:0})).toContain('On the due date')
      expect(render({execution_mode:mode, reminder_days:11})).toContain('min="0"')
    }
    expect(render({execution_mode:'remind'})).not.toContain('Notify after posting')
    const custom = render({execution_mode:'confirm', reminder_days:11, notify_after:true})
    expect(custom).toContain('value="11"')
    expect(custom).toContain('max="365"')
    expect(custom).toContain('type="checkbox" checked=""')
  })
})
