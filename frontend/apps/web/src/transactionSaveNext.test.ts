import { afterEach, describe, expect, it, vi } from 'vitest'
import { defaultFinancialDetails, txDefaults } from '@beecount/web-features'
import { canRecordAgain, nextTransactionDraft } from '../../../packages/web-features/src/lib/transactionEditor'

afterEach(() => vi.useRealTimers())

describe('再记一笔', () => {
  it.each(['expense', 'income'] as const)('保留 %s 的账户、分类、币种，今天刷新当前时间', (tx_type) => {
    const now = new Date(2026, 11, 29, 13, 7, 31)
    vi.useFakeTimers()
    vi.setSystemTime(now)
    const saved = {
      ...txDefaults(), tx_type, amount: '209', note: '午餐', currency: 'USD',
      happened_at: new Date(2026, 11, 29, 9, 1, 3).toISOString(),
      account_id: 'a', account_name: '外币账户', category_id: 'lunch', category_name: '餐饮',
      tags: ['出差'], attachments: [{ fileName: 'receipt.jpg' }],
      exclude_from_budget: true, exclude_from_stats: true,
      financial_details: { ...defaultFinancialDetails, discount_minor: 900, reimbursable: true },
    }
    expect(canRecordAgain(saved)).toBe(true)
    const draft = nextTransactionDraft(saved)
    expect(draft).toEqual({
      ...txDefaults(), tx_type, category_kind: tx_type, category_id: 'lunch', category_name: '餐饮',
      account_id: 'a', account_name: '外币账户', currency: 'USD', happened_at: now.toISOString(),
    })
    expect(saved.attachments).toHaveLength(1)
  })

  it('补录时保持原来的本地日期和时间，转账只保留两个端点', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 11, 29, 0, 1))
    const previous = new Date(2026, 11, 28, 23, 59, 43).toISOString()
    const pair = { from_account_id: 'out', from_account_name: '活期', to_account_id: 'in', to_account_name: '零钱' }
    const saved = {
      ...txDefaults(), ...pair, tx_type: 'transfer' as const, happened_at: previous,
      amount: '90', account_name: '旧账户', category_name: '旧分类',
      financial_details: { ...defaultFinancialDetails, fee_minor: 200 },
    }
    expect(canRecordAgain(saved)).toBe(true)
    expect(nextTransactionDraft(saved)).toEqual({
      ...txDefaults(), ...pair, tx_type: 'transfer', category_kind: 'transfer', happened_at: previous,
    })
  })

  it('编辑、退款、报销到账和关联借还款不允许再记', () => {
    const form = txDefaults()
    expect(canRecordAgain({ ...form, editingId: 'saved' })).toBe(false)
    for (const settlement_kind of ['refund', 'reimbursement_receipt'] as const) {
      expect(canRecordAgain({ ...form, financial_details: { ...defaultFinancialDetails, settlement_kind } })).toBe(false)
    }
    expect(canRecordAgain({ ...form, financial_details: { ...defaultFinancialDetails, debt_origin_id: 'debt' } })).toBe(false)
  })
})
