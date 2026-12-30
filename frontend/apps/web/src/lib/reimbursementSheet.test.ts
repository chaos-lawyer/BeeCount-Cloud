import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FinancialDetails, ReadTransaction } from '@beecount/api-client'
import {
  ChangedClaims, claimCurrency, claimMinor, claimsMatch, claimView, editedGroup, loadClaims, makeSheet,
  mergeClaims, sheetClipboard, splitClaim, validateSheet,
} from './reimbursementSheet'

const details: FinancialDetails = { reimbursable: true, discount_minor: 0, fee_minor: 0, fee_mode: 'added' }
const when = (day: number) => new Date(2026, 2, day, 0, 5).toISOString()
function expense(id: string, patch: Partial<ReadTransaction> = {}): ReadTransaction {
  return {
    id, ledger_id: 'book', tx_index: 0, tx_type: 'expense', amount: 13.60, currency_code: 'CNY',
    happened_at: when(1), note: '  出差车费  ', category_kind: 'expense', category_name: '交通',
    account_name: '现金', from_account_name: null, to_account_name: null, attachments: null,
    tags: null, tags_list: [], last_change_id: 20, revision: 12, financial_details: details,
    settlement_totals: { refund_minor: 120, reimbursement_minor: 225 }, ...patch,
  }
}

describe('reimbursement sheet amounts', () => {
  it('uses remaining original-currency cents after refunds and partial receipts', () => {
    const row = expense('fare', { currency_code: 'usd', native_amount: 96.63 })
    expect(claimView(row)).toBe('pending')
    expect(claimMinor(row, 'pending')).toBe(1015)
    expect(makeSheet([row], 'pending')).toEqual([{
      id: 'fare', date: '2026-03-01', amountMinor: 1015, reason: '出差车费', project: '', invoice: '',
    }])
    expect(claimMinor(expense('new', { settlement_totals: null }), 'pending')).toBe(1360)
  })

  it('orders same-day round trips by time and flags edited groups before a split', () => {
    const rows = [
      expense('return', { happened_at: new Date(2026, 2, 1, 18).toISOString() }),
      expense('out', { happened_at: new Date(2026, 2, 1, 8).toISOString() }),
    ]
    const lines = makeSheet(rows, 'pending')
    expect(lines.map(line => line.id)).toEqual(['out', 'return'])
    const [both] = mergeClaims(lines, new Set(['out', 'return']))
    expect(editedGroup(both)).toBe(false)
    expect(editedGroup({ ...both, reason: '往返' })).toBe(true)
    expect(editedGroup({ ...both, project: '项目' })).toBe(true)
    expect(editedGroup({ ...both, date: '2026-03-03' })).toBe(true)
  })

  it('uses only receipts for settled, manually closed and overpaid originals', () => {
    const rows = [
      expense('paid', { settlement_totals: { refund_minor: 120, reimbursement_minor: 1240 } }),
      expense('manual', { financial_details: { ...details, reimbursement_closed: true } }),
      expense('over', { settlement_totals: { refund_minor: 0, reimbursement_minor: 1500 } }),
    ]
    expect(rows.map(claimView)).toEqual(['closed', 'closed', 'closed'])
    const lines = makeSheet(rows, 'closed')
    expect(lines.map(line => line.amountMinor)).toEqual([1240, 225, 1500])
    expect(validateSheet(lines, rows, 'closed', 'CNY')).toBe(true)
    expect(validateSheet(lines, rows, 'pending', 'CNY')).toBe(false)
    const refund = expense('refund', { settlement_totals: { refund_minor: 1360, reimbursement_minor: 0 } })
    expect(claimView(refund)).toBe('closed')
    expect(claimMinor(refund, 'closed')).toBe(0)
    expect(validateSheet(makeSheet([refund], 'closed'), [refund], 'closed', 'CNY')).toBe(false)
  })

  it('excludes non-claim expenses, transfers, receipts and folded display rows', () => {
    const member = { ...expense('member'), ledger_id: 'book', ledger_name: '账本',
      created_by_user_id: null, created_by_email: null }
    for (const patch of [
      { financial_details: null }, { financial_details: { ...details, reimbursable: false } },
      { tx_type: 'transfer' }, { tx_type: 'income' }, { reimbursement_group: [member] },
    ] satisfies Partial<ReadTransaction>[]) {
      expect(claimView(expense('excluded', patch))).toBeNull()
    }
  })
})

describe('editable lines and original identities', () => {
  const rows = [
    expense('last', { happened_at: when(3), amount: 8, settlement_totals: null, note: '   ', category_name: '住宿' }),
    expense('early'),
    expense('middle', { happened_at: when(2), amount: 0.07, settlement_totals: null, note: '出差车费' }),
  ]
  const originals = makeSheet(rows, 'pending').map((line, index) => ({
    ...line, project: ['项目甲', '项目甲', '项目乙'][index], invoice: ['电子', '', '纸质'][index],
  }))

  it('merges in local date order, retaining edited source texts for later splitting', () => {
    expect(originals.map(line => line.id)).toEqual(['early', 'middle', 'last'])
    expect(originals[2].reason).toBe('住宿')
    expect(mergeClaims(originals, new Set(['last']))).toBe(originals)
    const joined = mergeClaims(originals, new Set(['last', 'early']))
    expect(joined).toEqual([{
      ...originals[0], date: '2026-03-01', amountMinor: 1815, project: '项目甲、项目乙',
      reason: '出差车费、住宿', invoice: '电子、纸质', parts: [originals[0], originals[2]],
    }, originals[1]])
    const all = mergeClaims(joined, new Set(['middle', 'early']))
    expect(all).toHaveLength(1)
    expect(all[0]).toMatchObject({ amountMinor: 1822, reason: '出差车费、住宿', project: '项目甲、项目乙' })
    expect(validateSheet(all, rows, 'pending', 'CNY')).toBe(true)
    expect(splitClaim([{ ...all[0], reason: '合并说明' }], 'early')).toEqual(originals)
  })

  it('does not replace text typed on a merged line when adding another original', () => {
    const [line, extra] = mergeClaims(originals, new Set(['last', 'early']))
    const edited = { ...line, project: '一、试点', reason: '合并说明', invoice: '凭证甲' }
    const [result] = mergeClaims([edited, extra], new Set([edited.id, extra.id]))
    expect(result).toMatchObject({ project: '一、试点、项目甲', reason: '合并说明、出差车费', invoice: '凭证甲' })
    expect(splitClaim([result], result.id)).toEqual(originals)
  })

  it('keeps edits on return to the picker and restores originals after partial deselection', () => {
    const joined = mergeClaims(originals, new Set(['last', 'early']))
    const edited = [{ ...joined[0], reason: '汇总', date: '2026-03-04' }, joined[1]]
    expect(makeSheet(rows, 'pending', edited)).toEqual([joined[1], edited[0]])
    const retained = rows.filter(row => row.id !== 'early')
    const rebuilt = makeSheet(retained, 'pending', edited)
    expect(rebuilt).toEqual(originals.slice(1))
    expect(validateSheet(rebuilt, retained, 'pending', 'CNY')).toBe(true)
  })

  it('detects missing, duplicate and altered parts even if their grand total is unchanged', () => {
    const merged = mergeClaims(originals, new Set(['last', 'early']))
    const [line, solo] = merged
    const [a, b] = line.parts!
    const changed = [{ ...a, amountMinor: a.amountMinor - 1 }, { ...b, amountMinor: b.amountMinor + 1 }]
    for (const invalid of [
      [line], [line, solo, solo], [{ ...line, parts: changed }, solo],
      [{ ...line, amountMinor: line.amountMinor + 1 }, solo],
      [{ ...line, date: '2026-02-29' }, solo], [{ ...line, reason: '字'.repeat(32768) }, solo],
    ]) expect(validateSheet(invalid, rows, 'pending', 'CNY')).toBe(false)
    expect(validateSheet(merged, [...rows, rows[0]], 'pending', 'CNY')).toBe(false)
  })

  it('requires one ledger and one effective currency across all merged parts', () => {
    const merged = mergeClaims(originals, new Set(['last', 'early']))
    const legacy = rows.map((row, index) => ({ ...row, currency_code: index ? 'cny' : null }))
    expect(claimCurrency(legacy[0], 'cny')).toBe('CNY')
    expect(validateSheet(merged, legacy, 'pending', 'CNY')).toBe(true)
    for (const patch of [{ ledger_id: 'other' }, { currency_code: 'USD' }]) {
      expect(validateSheet(merged, [{ ...rows[0], ...patch }, ...rows.slice(1)], 'pending', 'CNY')).toBe(false)
    }
  })

  it('checks the category used as a fallback when a blank note supplies no reason', () => {
    const original = rows[0]
    const renamed = { ...original, category_name: '酒店' }
    expect(claimsMatch([original], new Map([[original.id, renamed]]))).toBe(false)
  })

  it('rejects a new receipt or refund even with the same revision and still-pending status', () => {
    const original = rows[1]
    const matches = (patch: Partial<ReadTransaction>) =>
      claimsMatch([original], new Map([[original.id, { ...original, ...patch }]]))
    expect(matches({})).toBe(true)
    expect(claimsMatch([original], new Map())).toBe(false)
    expect(matches({ settlement_totals: { refund_minor: 120, reimbursement_minor: 226 } })).toBe(false)
    expect(matches({ settlement_totals: { refund_minor: 121, reimbursement_minor: 225 } })).toBe(false)
    expect(matches({ settlement_totals: { refund_minor: 119, reimbursement_minor: 226 } })).toBe(false)
    expect(matches({ ledger_id: 'other' })).toBe(false)
    expect(matches({ revision: 13 })).toBe(false)
    expect(matches({ currency_code: 'USD' })).toBe(false)
  })
})

describe('claim pagination', () => {
  afterEach(() => vi.unstubAllGlobals())
  const first = Array.from({ length: 1000 }, (_, index) => expense(String(index)))

  it('loads every page through the ledger endpoint with the same filter and abort signal', async () => {
    const http = vi.fn()
      .mockResolvedValueOnce(Response.json(first))
      .mockResolvedValueOnce(Response.json([expense('tail')]))
    vi.stubGlobal('fetch', http)
    const signal = new AbortController().signal
    const loaded = await loadClaims('token', 'book', 'pending', signal)
    expect(loaded.size).toBe(1001)
    expect(loaded.get('tail')?.note).toBe('  出差车费  ')
    expect(http).toHaveBeenCalledTimes(2)
    for (const [index, [input, init]] of http.mock.calls.entries()) {
      const url = new URL(input, 'https://test.invalid')
      expect(url.pathname).toMatch(/\/read\/ledgers\/book\/transactions$/)
      expect(url.searchParams.get('reimbursement')).toBe('pending')
      expect(url.searchParams.get('limit')).toBe('1000')
      expect(Number(url.searchParams.get('offset'))).toBe(index * 1000)
      expect(init.signal).toBe(signal)
    }
  })

  it('discards a response arriving after a change of scope, even if fetch ignored cancellation', async () => {
    const abort = new AbortController()
    const http = vi.fn(async () => {
      abort.abort()
      return Response.json(first)
    })
    vi.stubGlobal('fetch', http)
    await expect(loadClaims('token', 'book', 'pending', abort.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(http).toHaveBeenCalledOnce()
  })

  it('refuses repeated IDs across a moving page boundary and rows from another ledger or status', async () => {
    const signal = new AbortController().signal
    for (const bad of [first[999], expense('outside', { ledger_id: 'other' }),
      expense('closed', { financial_details: { ...details, reimbursement_closed: true } })]) {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json(first)).mockResolvedValueOnce(Response.json([bad])))
      await expect(loadClaims('token', 'book', 'pending', signal)).rejects.toBeInstanceOf(ChangedClaims)
    }
  })
})

it('pastes exactly five columns per line with two decimal places and inert formula prefixes', () => {
  const [line] = makeSheet([expense('fare')], 'pending')
  const text = sheetClipboard([
    { ...line, project: '=1+1', reason: ' +费用\r\n第二行', invoice: '@凭证\t编号' },
    { ...line, date: '2026-03-02', amountMinor: 7, project: '\t-1', reason: '中文\u0000说明', invoice: '' },
  ])
  expect(text.split('\n').map(row => row.split('\t'))).toEqual([
    ['2026-03-01', '10.15', "'=1+1", "' +费用 第二行", "'@凭证 编号"],
    ['2026-03-02', '0.07', "' -1", '中文 说明', ''],
  ])
})

it('formats large amounts without losing a cent during clipboard conversion', () => {
  const [line] = makeSheet([expense('fare')], 'pending')
  expect(sheetClipboard([{ ...line, amountMinor: 9007199254740990 }]).split('\t')[1]).toBe('90071992547409.90')
})
