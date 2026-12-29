import { describe, expect, it } from 'vitest'
import type {
  FinancialDetails, ReadLedger, TxPayload, WorkspaceAccount, WorkspaceCategory, WorkspaceTransaction,
} from '@beecount/api-client'
import { adjustAccounts, localAnalytics } from './analytics'
import { projectTransaction } from './query'

const ledger: ReadLedger = {
  ledger_id: 'book', ledger_name: '家庭', currency: 'CNY', month_start_day: 15,
  role: 'owner', transaction_count: 0, income_total: 0, expense_total: 0, balance: 0,
  exported_at: null, updated_at: '2026-01-01T00:00:00Z',
}
const parent: WorkspaceCategory = {
  id: 'food', name: '餐饮', kind: 'expense', level: 1, parent_name: null,
  ledger_id: null, ledger_name: null, created_by_user_id: 'owner', created_by_email: null,
  last_change_id: 1, sort_order: 0, icon: null, icon_type: null,
}
const categories: WorkspaceCategory[] = [
  parent, { ...parent, id: 'tea', name: '饮品', level: 2, parent_sync_id: 'food' },
  { ...parent, id: 'rice', name: '主食', level: 2, parent_sync_id: 'food' },
]
const details: FinancialDetails = { fee_minor: 0, fee_mode: 'added', discount_minor: 0, reimbursable: false }

function tx(id: string, payload: Partial<TxPayload> = {}) {
  return projectTransaction(ledger, 'owner', id, {
    happened_at: '2026-01-20T00:00:00Z', tx_type: 'expense', amount: 10, ...payload,
  })
}
function analytics(rows: WorkspaceTransaction[], params = 'scope=all') {
  return localAnalytics(rows, ledger, new URLSearchParams(params), categories)
}

describe('离线收支统计', () => {
  it('账本周期使用本地日期分桶，跨年和结束时间与服务端一致', () => {
    const rows = [
      tx('begin', { happened_at: '2025-12-14T16:00:00Z' }),
      tx('last', { happened_at: '2026-01-14T15:59:59Z' }),
      tx('next', { happened_at: '2026-01-14T16:00:00Z' }),
    ]
    const month = analytics(rows, 'period=2025-12&tz_offset_minutes=480')
    expect(month.range).toMatchObject({
      start_at: '2025-12-14T16:00:00.000Z', end_at: '2026-01-14T15:59:59.000Z',
    })
    expect(month.series.map(s => s.bucket)).toEqual(['2025-12-15', '2026-01-14'])
    expect(analytics(rows, 'scope=year&period=2025&tz_offset_minutes=480').series)
      .toMatchObject([{ bucket: '2025-12', expense: 20 }])
    expect(analytics(rows, 'scope=all&tz_offset_minutes=480').series.map(s => s.bucket))
      .toEqual(['2025-12', '2026-01'])
  })

  it('自然月日历记录全部流水，排除统计、待报销、待折算不计收入支出', () => {
    const rows = [
      tx('ignore', { exclude_from_stats: true }),
      tx('pending', { financial_details: { ...details, reimbursable: true } }),
      tx('usd', { currency_code: 'USD' }),
      tx('converted', { tx_type: 'income', currency_code: 'USD', native_amount: 73 }),
      tx('transfer', { tx_type: 'transfer' }),
    ]
    const result = analytics(rows, 'period=2026-01&natural_month=true')
    expect(result.summary).toMatchObject({
      transaction_count: 2, recorded_count: 5, expense_total: 0, income_total: 73, balance: 73,
    })
    expect(result.series).toMatchObject([{ tx_count: 5, pending_conversion_count: 1, income: 73 }])
    expect(analytics(rows).series[0].tx_count).toBe(3)
  })

  it('跨期退款按原交易汇率减少支出并优先冲减指定分类，父类去重', () => {
    const rows = [
      tx('expense', { currency_code: 'USD', native_amount: 70, financial_details: {
        ...details, refund_category_id: 'rice', splits: [
          { category_id: 'rice', category_name: '主食', amount_minor: 600 },
          { category_id: 'tea', category_name: '饮品', amount_minor: 400 },
        ],
      } }),
      tx('refund', { tx_type: 'income', amount: 2, native_amount: 15, happened_at: '2026-03-01T12:00:00Z',
        financial_details: { ...details, settlement_kind: 'refund', original_transaction_id: 'expense' } }),
    ]
    const result = analytics(rows, 'period=2026-01')
    expect(result.summary).toMatchObject({ transaction_count: 1, expense_total: 56, balance: -56 })
    expect(result.category_ranks).toMatchObject([{
      category_id: 'food', total: 56, tx_count: 1, direct_total: 0, direct_tx_count: 0,
      sub_categories: [{ category_id: 'rice', total: 28 }, { category_id: 'tea', total: 28 }],
    }])
    expect(analytics(rows, 'period=2026-02').summary.income_total).toBe(0)
  })

  it('按时间和 ID 顺序计算到账超额，使用到账时的汇率计入收入', () => {
    const receipt = { ...details, settlement_kind: 'refund', original_transaction_id: 'origin' } as const
    const rows = [
      tx('origin'),
      tx('b', { tx_type: 'income', amount: 6, native_amount: 42, financial_details: receipt }),
      tx('a', { tx_type: 'income', amount: 7, native_amount: 49.7, financial_details: receipt }),
    ]
    const result = analytics(rows, 'scope=all&metric=income')
    expect(result.summary).toMatchObject({ income_total: 21, expense_total: 0, transaction_count: 2 })
    expect(result.category_ranks).toMatchObject([{ total: 21, tx_count: 1 }])
  })

  it('报销已关闭按剩余金额计支出，转账只按折算的手续费计支出', () => {
    const result = analytics([
      tx('closed', { financial_details: { ...details, reimbursable: true, reimbursement_closed: true } }),
      tx('paid', { tx_type: 'income', amount: 6, financial_details: {
        ...details, settlement_kind: 'reimbursement_receipt', original_transaction_id: 'closed',
      } }),
      tx('transfer', { tx_type: 'transfer', native_amount: 70,
        financial_details: { ...details, fee_minor: 200, discount_minor: 50 } }),
    ])
    expect(result.summary).toMatchObject({ expense_total: 18, income_total: 0 })
    expect(result.category_ranks[0]).toMatchObject({ category_name: '手续费', total: 14 })
  })

  it('年度异常按已发生月份中位数归因，余额视图无需分类排行', () => {
    const rows = [100, 120, 500].map((amount, i) => tx(String(i), {
      amount, category_id: 'tea', happened_at: '2026-0' + (i + 1) + '-20T00:00:00Z',
    }))
    const year = analytics(rows, 'scope=year&period=2026&metric=balance')
    expect(year.category_ranks).toHaveLength(0)
    expect(year.anomaly_months).toMatchObject([{
      bucket: '2026-03', expense: 500, baseline: 120,
      top_attributions: [{ category_name: '餐饮', amount: 500, median_others: 110 }],
    }])
  })
})

describe('账户余额增量', () => {
  const cash: WorkspaceAccount = {
    id: 'cash', name: '现金', account_type: 'cash', currency: 'USD', initial_balance: 10, balance: 50,
    ledger_id: '', ledger_name: '', created_by_user_id: 'owner', created_by_email: null,
    tx_count: 3, expense_total: 20, income_total: 60, last_change_id: 1,
  }
  const card = { ...cash, id: 'card' }
  it('编辑切换账户并改为收入，先撤销旧原币金额，再计入新金额', () => {
    const rows = adjustAccounts([cash, card],
      [tx('x', { account_id: 'cash', native_amount: 70, exclude_from_stats: true })],
      [tx('x', { tx_type: 'income', account_id: 'card', amount: 11, native_amount: 77 })])
    expect(rows).toMatchObject([
      { tx_count: 2, expense_total: 10, income_total: 60, balance: 60 },
      { tx_count: 4, expense_total: 20, income_total: 71, balance: 61 },
    ])
    expect(cash.balance).toBe(50)
  })
  it('转账两端各计一笔，付款端包含手续费减优惠，删除后还原余额', () => {
    const row = tx('t', { tx_type: 'transfer', from_account_id: 'cash', to_account_id: 'card',
      financial_details: { ...details, fee_minor: 120, discount_minor: 55 } })
    const after = adjustAccounts([cash, card], [], [row])
    expect(after).toMatchObject([
      { balance: 39.35, expense_total: 20, tx_count: 4 },
      { balance: 60, income_total: 60, tx_count: 4 },
    ])
    expect(adjustAccounts(after, [row], [])).toEqual([cash, card])
  })
})
