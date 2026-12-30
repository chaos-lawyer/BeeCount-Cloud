import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { type WorkspaceTransaction } from '@beecount/api-client'
import { LocaleProvider } from '@beecount/ui'

import { dictionaries } from './i18n'
import {
  aggregateByDay, calendarDayStatus, loadCalendarDay, selectedInMonth, signedAmount, type DayBucket,
} from './lib/calendar'
import { DayCell, DayDetailHeader, DayTxList, LoadError } from './pages/sections/CalendarPage'

const dateKey = '2026-12-01'
const row: WorkspaceTransaction = {
  id: 't1', ledger_id: 'travel', ledger_name: 'Travel',
  created_by_email: null, created_by_user_id: null,
  tx_index: 0, tx_type: 'expense', amount: 10, native_amount: 72,
  happened_at: '2026-12-01T04:00:00Z', note: 'Food court',
  category_name: 'Lunch', category_kind: 'expense', account_name: 'Card',
  from_account_name: null, to_account_name: null, tags: null, tags_list: ['trip'],
  attachments: null, currency_code: 'USD', last_change_id: 1,
}
const empty = { bucket: dateKey, income: 0, expense: 0, balance: 0 }
const transfer: WorkspaceTransaction = {
  ...row, tx_type: 'transfer', from_account_name: 'Card', to_account_name: 'Cash',
  category_name: null, account_name: null,
}
function render(content: ReactNode) {
  return renderToStaticMarkup(<LocaleProvider dictionaries={dictionaries}>{content}</LocaleProvider>)
}
function header(bucket?: DayBucket, rows: WorkspaceTransaction[] = [], ready = true) {
  return render(<DayDetailHeader dateKey={dateKey} bucket={bucket} currency="CNY"
    rows={rows} ready={ready} onAddForDate={vi.fn()} />)
}
function list(...txs: WorkspaceTransaction[]) {
  return render(<DayTxList txs={txs} currency="CNY" loading={false} />)
}
function cell(bucket: DayBucket) {
  return render(<DayCell dateKey={dateKey} bucket={bucket} inFocusedMonth isToday
    isSelected monthMaxAbsNet={100} currency="CNY" onSelect={vi.fn()} />)
}
afterEach(() => vi.unstubAllGlobals())

describe('日历按日期新增记账', () => {
  afterEach(() => vi.useRealTimers())

  it('跨月格保留独立的选日按钮，日期数字和详情标题使用完整日期', () => {
    vi.useFakeTimers().setSystemTime(new Date(2026, 11, 2, 8))
    const label = dictionaries.en['transactions.addForDate'].replace('{date}', dateKey)
    const html = render(<DayCell dateKey={dateKey} bucket={undefined} inFocusedMonth={false}
      isToday={false} isSelected={false} monthMaxAbsNet={0} currency="CNY"
      onSelect={vi.fn()} onAddForDate={vi.fn()} />)
    expect(html).toContain(`aria-label="${dateKey}" aria-pressed="false"`)
    expect(html).toContain(`aria-label="${label}"`)
    expect(html).toMatch(/<\/button>.*<button/)
    expect(header()).toContain(`aria-label="${label}"`)
    expect(header()).toContain(`>${dictionaries.en['calendar.addTx']}</button>`)
    expect(render(<DayTxList txs={[{ ...row, happened_at: new Date(2026, 11, 1, 12).toISOString() }]}
      currency="CNY" loading={false} onAddForDate={vi.fn()} />)).toContain(`aria-label="${label}"`)
  })

  it('只读账本和未来日期只保留选日查看入口', () => {
    vi.useFakeTimers().setSystemTime(new Date(2026, 11, 2, 8))
    for (const props of [{ dateKey }, { dateKey: '2026-12-03', onAddForDate: vi.fn() }]) {
      const html = render(<DayCell {...props} bucket={undefined} inFocusedMonth isToday={false}
        isSelected monthMaxAbsNet={0} currency="CNY" onSelect={vi.fn()} />)
      expect(html.match(/<button/g)).toHaveLength(1)
      expect(html).toContain('aria-pressed="true"')
      expect(render(<DayDetailHeader {...props} bucket={undefined} currency="CNY" rows={[]} ready />))
        .not.toContain('<button')
    }
  })
})

describe('日历净额和交易笔数', () => {
  it('切月同步移动所选日，短月取月末', () => {
    expect(selectedInMonth('2024-02', '2024-01-31')).toBe('2024-02-29')
    expect(selectedInMonth('2026-02', '2026-01-29')).toBe('2026-02-28')
    expect(selectedInMonth('2027-01', '2026-12-05')).toBe('2027-01-05')
  })

  it('日格、无障碍说明和右栏保持同一净额方向，保留分且零不显示正负号', () => {
    expect(signedAmount(2.34, 'EUR')).toBe('+EUR 2.34')
    expect(signedAmount(-0, 'EUR')).toBe('EUR 0.00')
    const bucket = aggregateByDay([{ ...empty, income: 3.11, expense: 3.14, tx_count: 2 }]).get(dateKey)!
    expect(bucket.net).toBe(-0.03)
    expect(cell(bucket)).toContain('−0.03')
    expect(cell(bucket)).toContain('Net −CNY 0.03')
    expect(header(bucket)).toContain('−CNY 0.03')
    const positive = aggregateByDay([{ ...empty, income: 3 }]).get(dateKey)!
    expect(header(positive)).toContain('+CNY 3.00')
    expect(header(positive)).not.toContain('++')
  })

  it('只有转账、排除统计、净额相抵及纯还款不会显示为无交易', () => {
    expect(aggregateByDay([empty]).size).toBe(0)
    expect(header()).toContain(dictionaries.en['calendar.empty.day'])
    const zero = aggregateByDay([{ ...empty, tx_count: 1 }]).get(dateKey)!
    expect(cell(zero)).toContain('Transactions: 1')
    expect(header(zero, [transfer])).toContain(dictionaries.en['calendar.transfers'])
    expect(header(zero, [transfer])).not.toContain(dictionaries.en['calendar.empty.day'])
    expect(header(zero, [{ ...row, exclude_from_stats: true }])).toContain(dictionaries.en['calendar.excluded'])
    expect(calendarDayStatus([row], zero)).toBe('neutral')
    expect(calendarDayStatus([transfer])).toBe('transfers')
    const offset = aggregateByDay([{ ...empty, income: 3, expense: 3, tx_count: 2 }]).get(dateKey)!
    expect(header(offset)).toContain(dictionaries.en['calendar.balanced'])
    expect(header(offset)).not.toContain('+CNY')
  })

  it('日历保留报表净额，只在当日明细完整后补充原币待报销和到账，隐藏时不泄露金额', () => {
    const bucket = aggregateByDay([{ ...empty, expense: 127.2, tx_count: 3 }]).get(dateKey)!
    const advance = { ...row, amount: 23.6, settlement_totals: { refund_minor: 300, reimbursement_minor: 700 },
      financial_details: { reimbursable: true, discount_minor: 0, fee_minor: 0, fee_mode: 'added' as const } }
    const received = { ...row, tx_type: 'income' as const, id: 'paid', amount: 7, exclude_from_stats: true,
      financial_details: { ...advance.financial_details, reimbursable: false,
        settlement_kind: 'reimbursement_receipt' as const, original_transaction_id: row.id } }
    const rows = [advance, received]
    const html = header(bucket, rows)
    expect(html).toContain('−CNY 127.20')
    expect(html).toMatch(/Pending reimbursements \$<span[^>]*>13\.60/)
    expect(html).toMatch(/Reimbursement \$<span[^>]*>7\.00/)
    expect(header(bucket, rows, false)).not.toContain('Pending reimbursements')
    const hidden = render(<>
      <DayDetailHeader dateKey={dateKey} bucket={bucket} currency="CNY" rows={rows} ready hideAmounts />
      <DayTxList txs={rows} loading={false} currency="CNY" hideAmounts />
      <DayCell dateKey={dateKey} bucket={bucket} inFocusedMonth isToday hideAmounts
        isSelected monthMaxAbsNet={200} currency="CNY" onSelect={vi.fn()} />
    </>)
    expect(hidden).not.toMatch(/127\.2|23\.60|13\.60|7\.00|#205da1|#6443a0/)
  })

  it('只含未折算交易时不展示假零，有部分折算时显式解释净额范围', () => {
    const pending = { ...empty, tx_count: 1, pending_conversion_count: 1 }
    const all = aggregateByDay([pending]).get(dateKey)!
    expect(header(all)).not.toContain('CNY 0.00')
    expect(header(all)).toContain('Awaiting conversion: 1')
    expect(cell(all)).toContain('Unconverted')
    const partial = aggregateByDay([{ ...pending, expense: 3, tx_count: 2 }]).get(dateKey)!
    expect(header(partial)).toContain('−CNY 3.00')
    expect(header(partial)).toContain(dictionaries.en['calendar.partialNet'])
    expect(header(partial)).toContain('Awaiting conversion: 1')
  })
})

describe('日历明细沿用标准交易行', () => {
  it('明确区分原币与账本币，汇率等于 1 仍给出折算值，缺失汇率不把原额当本币', () => {
    expect(list(row)).toContain('-USD 10.00')
    expect(list(row)).toContain('≈ CNY 72.00')
    expect(list(row)).toContain('trip')
    expect(list({ ...row, native_amount: 10 })).toContain('≈ CNY 10.00')
    const missing = list({ ...row, native_amount: null })
    expect(missing).toContain('Unconverted')
    expect(missing).not.toContain('CNY 10.00')
  })

  it('转账展示方向、手续费及折算金额', () => {
    const html = list({ ...transfer, financial_details: {
      reimbursable: false, discount_minor: 0, fee_minor: 200, fee_mode: 'added',
    } })
    expect(html).toContain('Card → Cash')
    expect(html).toContain('Transfer fee USD 2.00')
    expect(html).toContain('≈ CNY 14.40')
  })

  it('合并报销按成员求和，不把首笔当整组', () => {
    const one: WorkspaceTransaction = { ...row, tx_type: 'income' }
    const two = { ...one, id: 't2', amount: 20, native_amount: 144 }
    const html = list({ ...one, reimbursement_group: [one, two] })
    expect(html).toContain('Reimbursements (2)')
    expect(html).toContain('≈ CNY 216.00')
    expect(list({ ...one, reimbursement_group: [one, { ...two, native_amount: null }] })).toContain('Unconverted')
  })
})

describe('日历明细完整性', () => {
  it('跨页加载同日记录，按合并后的行数续取', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ total: 201, items: Array(200).fill(row) }))
      .mockResolvedValueOnce(Response.json({ total: 201, items: [transfer] }))
    vi.stubGlobal('fetch', fetch)
    const rows = await loadCalendarDay('token', 'travel', dateKey, new AbortController().signal)
    expect(rows).toHaveLength(201)
    const query = new URL(fetch.mock.calls[1][0], 'https://local.invalid').searchParams
    expect(query.get('offset')).toBe('200')
    expect(query.get('group_reimbursements')).toBe('true')
    expect(query.get('date_from')).toBe(new Date(2026, 11, 1).toISOString())
    expect(query.get('date_to')).toBe(new Date(2026, 11, 2).toISOString())
  })

  it('异常响应保留失败状态与重试入口，不声称无交易', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ total: 20, items: [] })))
    await expect(loadCalendarDay('token', 'travel', dateKey, new AbortController().signal)).rejects.toThrow()
    expect(header(undefined, [], false)).not.toContain(dictionaries.en['calendar.empty.day'])
    const error = render(<LoadError message={dictionaries.en['calendar.dayFailed']} retry={vi.fn()} />)
    expect(error).toContain('role="alert"')
    expect(error).toContain('Retry')
  })
})
