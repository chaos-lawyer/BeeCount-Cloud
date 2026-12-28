import type { StatementLine, StatementSummary } from '@beecount/api-client'
import { describe, expect, it } from 'vitest'
import { emptyRange, importMinute, invalidRange, selectLines, selectStatements } from './dateFilter'

const before = '2025-12-31'
const after = '2026-01-01'

function statement(id: string, uploaded_at: string, period_end = before): StatementSummary {
  return {
    id, uploaded_at, period_end, period_start: '2025-12-01', bank: 'Test', bank_code: 'test',
    currency: 'CNY', opening_minor: 0, closing_minor: 0, computed_minor: 0, verified: true,
    status: 'unbound', total: 1, processed: 0, version: 1, ledger_id: null, bindings: {},
  }
}

function line(id: string, date: string | null, posted: string): StatementLine {
  return {
    id, date, posted, last4: '0000', description: '', note: '', amount_minor: 100,
    kind: 'expense', included: true, match: 'unbound', candidates: [], draft: null,
    result: null, current_tx: null, stale: false,
  }
}

const early = statement('early', '2025-12-31T15:59:59Z')
const midnight = statement('midnight', '2025-12-31T11:00:00-05:00')
const later = statement('later', '2026-01-01T00:00:59.999999+08:00', after)
const next = statement('next', '2026-01-01T00:01:00+08:00', after)
const inbox = [later, early, next, midnight]
const lines = [line('a', before, after), line('b', null, after), line('c', before, before)]

describe('statement dates in UTC+8', () => {
  it('converts ISO offsets across a year boundary and includes the entire final minute', () => {
    expect(importMinute(early)).toBe('2025-12-31T23:59')
    expect(importMinute(midnight)).toBe('2026-01-01T00:00')
    const range = { from: after, to: after, fromTime: '00:00', toTime: '00:00' }
    expect(selectStatements(inbox, 'uploaded_at', range, 'desc')).toEqual([later, midnight])
  })

  it('applies both time bounds on their own dates across midnight', () => {
    const range = { from: before, to: after, fromTime: '23:59', toTime: '00:00' }
    expect(invalidRange(range)).toBe(false)
    expect(selectStatements(inbox, 'uploaded_at', range, 'asc')).toEqual([early, midnight, later])
  })

  it('supports single bounds and ignores times without corresponding dates', () => {
    const from = { ...emptyRange, from: after, fromTime: '00:01', toTime: '00:00' }
    const to = { ...emptyRange, to: before }
    expect(selectStatements(inbox, 'uploaded_at', from, 'asc')).toEqual([next])
    expect(selectStatements(inbox, 'uploaded_at', to, 'asc')).toEqual([early])
    expect(selectStatements(inbox, 'uploaded_at', { ...from, from: '' }, 'desc'))
      .toEqual([next, later, midnight, early])
    expect(inbox).toEqual([later, early, next, midnight])
  })

  it('filters the statement period independently and breaks ties by import instant', () => {
    const range = { ...emptyRange, from: before, to: before }
    expect(selectStatements(inbox, 'period_end', range, 'desc')).toEqual([midnight, early])
    expect(selectStatements(inbox, 'period_end', range, 'asc')).toEqual([early, midnight])
  })
})

describe('statement line dates', () => {
  it('uses transaction seconds for day ties and preserves day-only entries on inclusive boundaries', () => {
    const morning = { ...line('a', before, before), time: '10:20:01' }
    const late = { ...morning, id: 'b', time: '10:20:02' }
    const nextDay = { ...line('c', after, after), time: '00:00:00' }
    const nextSecond = { ...nextDay, id: 'd', time: '00:00:01' }
    const dayOnly = line('e', before, before)
    const items = [morning, late, nextDay, nextSecond, dayOnly]
    const range = { from: before, fromTime: '10:20:02', to: after, toTime: '00:00:00' }
    expect(selectLines(items, 'date', range, 'desc')).toEqual([nextDay, late, dayOnly])
    expect(selectLines(items, 'date', emptyRange, 'asc')).toEqual([dayOnly, morning, late, nextDay, nextSecond])
    expect(selectLines(items, 'posted', range, 'asc')).toEqual([morning, late, dayOnly, nextDay, nextSecond])
    expect(selectLines(items, 'date', { ...range, to: before, toTime: range.fromTime }, 'desc'))
      .toEqual([late, dayOnly])
  })

  it('falls back to posting date and preserves source order within a day in both directions', () => {
    const [a, b, c] = lines
    expect(selectLines(lines, 'date', emptyRange, 'desc')).toEqual([b, a, c])
    expect(selectLines(lines, 'date', emptyRange, 'asc')).toEqual([a, c, b])
    expect(selectLines(lines, 'date', { ...emptyRange, from: after }, 'asc')).toEqual([b])
    expect(lines).toEqual([a, b, c])
  })

  it('selects a single posting day independently of transaction date', () => {
    const range = { ...emptyRange, from: after, to: after }
    expect(selectLines(lines, 'posted', range, 'asc')).toEqual(lines.slice(0, 2))
    expect(selectLines(lines, 'posted', { ...emptyRange, to: before }, 'desc')).toEqual([lines[2]])
  })
})

it.each([
  { from: after, to: before },
  { from: before, to: before, fromTime: '10:00', toTime: '09:59' },
  { from: '2025-02-29' },
  { to: after, toTime: '24:00' },
  { from: after, fromTime: '12:34:60' },
  { from: before, to: before, fromTime: '10:00:01', toTime: '10:00:00' },
])('rejects invalid ranges %o', partial => {
  const range = { ...emptyRange, ...partial }
  expect(invalidRange(range)).toBe(true)
  expect(selectStatements(inbox, 'uploaded_at', range, 'asc')).toEqual([])
  expect(selectLines(lines, 'date', range, 'desc')).toEqual([])
})
