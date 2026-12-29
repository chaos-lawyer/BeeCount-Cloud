import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  FinancialDetails, ReadBudget, ReadLedger, TxPayload, WorkspaceAccount, WorkspaceCategory, WorkspaceTag,
} from '@beecount/api-client'
import { localBudgetUsage, localCounts, localOverview } from './overview'
import { projectTransaction } from './query'

const ledger: ReadLedger = {
  ledger_id: 'book', ledger_name: '家庭', currency: 'CNY', month_start_day: 15,
  role: 'owner', transaction_count: 0, income_total: 0, expense_total: 0, balance: 0,
  exported_at: null, updated_at: '2026-01-01T00:00:00Z',
}
const owner = { created_by_user_id: 'owner', created_by_email: null, last_change_id: 1, ledger_id: '', ledger_name: '' }
const parent: WorkspaceCategory = {
  ...owner, id: 'food', name: '餐饮', kind: 'expense', level: 1, parent_name: null,
  sort_order: 0, icon: null, icon_type: null,
}
const categories: WorkspaceCategory[] = [
  parent, { ...parent, id: 'tea', name: '饮品', level: 2, parent_sync_id: 'food' },
]
const total: ReadBudget = {
  id: 'total', type: 'total', enabled: true, amount: 100, period: 'monthly', start_day: 1, last_change_id: 1,
}
const budgets: ReadBudget[] = [
  total, { ...total, id: 'parent', type: 'category', category_id: 'food' },
  { ...total, id: 'child', type: 'category', category_id: 'tea' },
]
const details: FinancialDetails = { fee_minor: 0, fee_mode: 'added', discount_minor: 0, reimbursable: false }
function tx(id: string, payload: Partial<TxPayload> = {}) {
  return projectTransaction(ledger, 'owner', id, {
    happened_at: '2026-01-20T00:00:00Z', tx_type: 'expense', amount: 10, ...payload,
  })
}

describe('本地首页', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-02-05T04:00:00Z'))
  })
  afterEach(() => { vi.useRealTimers() })

  it('计数包括排除收支的交易，按 UTC 天数计算首笔到今天', () => {
    const rows = [
      tx('a', { exclude_from_stats: true, happened_at: '2026-02-02T23:00:00Z' }),
      tx('b', { happened_at: '2026-02-03T00:00:00Z' }),
      tx('c', { happened_at: '2026-02-03T01:00:00Z' }),
    ]
    expect(localCounts(rows)).toEqual({
      tx_count: 3, distinct_days: 2, days_since_first_tx: 4, first_tx_at: '2026-02-02T23:00:00.000Z',
    })
    expect(localCounts([])).toEqual({ tx_count: 0, distinct_days: 0, days_since_first_tx: 0, first_tx_at: null })
  })

  it('预算周期按账本起始日，剔除待报销、未折算和排除预算，保留排除统计的支出', () => {
    const start = new Date(2026, 0, 15)
    const end = new Date(2026, 1, 15)
    const rows = [
      tx('outside', { happened_at: new Date(start.getTime() - 1).toISOString() }),
      tx('first', { happened_at: start.toISOString(), category_id: 'food', exclude_from_stats: true }),
      tx('end', { happened_at: end.toISOString() }),
      tx('skip', { exclude_from_budget: true }),
      tx('usd', { currency_code: 'USD' }),
      tx('pending', { financial_details: { ...details, reimbursable: true } }),
      tx('open', { currency_code: 'USD', native_amount: 70, financial_details: {
        ...details, refund_category_id: 'tea', splits: [
          { category_id: 'tea', category_name: '饮品', amount_minor: 600 },
          { category_id: 'other', category_name: '其它', amount_minor: 400 },
        ],
      } }),
      tx('refund', { tx_type: 'income', amount: 2, happened_at: '2026-02-16T00:00:00Z',
        financial_details: { ...details, settlement_kind: 'refund', original_transaction_id: 'open' } }),
    ]
    const cached = {
      items: [{ budget_id: 'total', used: 500 }], period_start: start.toISOString(),
      period_end: end.toISOString(), recurring_reserve: 25, recurring_reserve_items: [],
    }
    const usage = localBudgetUsage(budgets, rows, categories, ledger, cached)
    expect(usage.items).toEqual([
      { budget_id: 'total', used: 66 }, { budget_id: 'parent', used: 38 }, { budget_id: 'child', used: 28 },
    ])
    expect(usage.recurring_reserve).toBe(25)
    vi.setSystemTime(end)
    const next = localBudgetUsage(budgets, rows, categories, ledger, cached)
    expect(next.recurring_reserve).toBeUndefined()
    expect(next.items[0].used).toBe(10)
  })

  it('选择其他月份只切换月报，账户余额沿用全局值，标签按 ID 或历史名称聚合', () => {
    const account: WorkspaceAccount = {
      ...owner, id: 'cash', name: '现金', account_type: 'cash', currency: 'USD', initial_balance: 0,
      balance: 999, tx_count: 100,
    }
    const tag: WorkspaceTag = { ...owner, id: 'tag', name: 'Travel', color: null, tx_count: 100 }
    const rows = [
      tx('old', { happened_at: '2025-10-20T00:00:00Z', note: '旧账', tags: 'travel', account_id: 'cash' }),
      tx('current', { category_id: 'tea', native_amount: 65, tag_ids: ['tag'], account_id: 'cash' }),
      tx('income', { tx_type: 'income', category_name: '工资', amount: 150 }),
      { ...tx('other'), ledger_id: 'another' },
    ]
    const result = localOverview(ledger, rows, new URLSearchParams('period=2025-10&tz_offset_minutes=480'),
      [account], [tag], categories, budgets, { items: [] })
    expect(result.month_expense.summary.expense_total).toBe(10)
    expect(result.all_expense.summary.expense_total).toBe(75)
    expect(result.year_expense.summary.expense_total).toBe(65)
    expect(result.year_income.category_ranks).toMatchObject([{ category_name: '工资', total: 150 }])
    expect(result.accounts).toMatchObject([{ balance: 999, tx_count: 2, expense_total: 20 }])
    expect(result.tags).toMatchObject([{ tx_count: 2, expense_total: 75 }])
    expect(result.categories).toMatchObject([{ tx_count: 0 }, { tx_count: 1 }])
    expect(result.ledger_counts.tx_count).toBe(3)
    expect(tag.tx_count).toBe(100)
  })
})
