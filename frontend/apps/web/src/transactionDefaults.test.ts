import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReadAccount, ReadLedger, ReadTransaction, SettlementSummary } from '@beecount/api-client'
import { defaultFinancialDetails, financialAmounts, txDefaults } from '@beecount/web-features'
import { applyCategoryAccount, categoryAccountKey } from './hooks/useCategoryAccount'
import {
  lastReimbursementAccountId, rememberReimbursementAccount, settlementDraft, settlementPrefill,
} from './lib/settlementDefaults'

const ledger = { ledger_id: 'daily', role: 'owner', currency: 'CNY' } as ReadLedger
const original = {
  id: 'expense', tx_type: 'expense', ledger_id: 'daily', amount: 85,
  account_id: 'icbc', account_name: '旧名称', financial_details: { ...defaultFinancialDetails, reimbursable: true },
} as ReadTransaction
const bank: ReadAccount = {
  id: 'icbc', name: '工行卡', account_type: 'bank_card', initial_balance: 0, currency: 'CNY', last_change_id: 1,
}
const cash = { ...bank, id: 'cash', name: '现金' }
const accounts = [bank, cash]
const meal = { ...txDefaults(), category_id: 'meal', category_name: '三餐' }

describe('退款和报销的金额及收款账户', () => {
  beforeEach(() => {
    const store = new Map<string, string>()
    vi.stubGlobal('window', { localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
    } })
  })
  afterEach(() => vi.unstubAllGlobals())

  it.each(['refund', 'reimbursement_receipt'] as const)('%s 留空接受实付金额，手填覆盖，清空还原，不影响历史编辑', kind => {
    const prefill = settlementPrefill(original, kind, null)
    const draft = { ...txDefaults(), ...settlementDraft(prefill, '', ledger, accounts, 'me') }
    expect(draft.amount).toBe('')
    expect(financialAmounts(draft)).toEqual({ amount: 85, debit: 0, details: {
      ...defaultFinancialDetails, settlement_kind: kind, original_transaction_id: 'expense',
    } })
    expect(financialAmounts({ ...draft, amount: '20.01' })?.amount).toBe(20.01)
    expect(financialAmounts({ ...draft, amount: '90,02' })?.amount).toBe(90.02)
    for (const amount of [' ', '0', '0.00', '-5', '1e2', '5.434', '9007199254740993']) {
      expect(financialAmounts({ ...draft, amount })).toBeNull()
    }
    expect(financialAmounts({ ...draft, amount: '' })?.amount).toBe(85)
    expect(financialAmounts({ ...draft, editingId: 'receipt' })).toBeNull()
    expect(financialAmounts({ ...meal, settlementDefaultMinor: 8500 })).toBeNull()
  })

  it('退款只扣历次退款，报销扣除退款和已收报销款，离线时使用本地合计', () => {
    const tx = { ...original, settlement_totals: { refund_minor: 2000, reimbursement_minor: 1500 } }
    const summary: SettlementSummary = {
      original_transaction_id: original.id, original_amount_minor: 8500, received_minor: 3500,
      remaining_minor: 5000, excess_minor: 0, reimbursable: true, reimbursement_closed: false,
      receipts: [
        { id: 'r', kind: 'refund', happened_at: '', received_minor: 2000, applied_minor: 2000, excess_minor: 0 },
        { id: 'p', kind: 'reimbursement_receipt', happened_at: '', received_minor: 1500, applied_minor: 1500, excess_minor: 0 },
      ],
    }
    for (const detail of [summary, null]) {
      expect(settlementPrefill(tx, 'refund', detail).defaultMinor).toBe(6500)
      expect(settlementPrefill(tx, 'reimbursement_receipt', detail).defaultMinor).toBe(5000)
    }
    const pending = {
      id: 'pending', target: 'local:pending', ledgerId: ledger.ledger_id, ledgerName: '', created: 1,
      method: 'POST' as const, body: { base_change_id: 1, financial_details: {
        ...defaultFinancialDetails, settlement_kind: 'reimbursement_receipt' as const, original_transaction_id: original.id,
      } },
    }
    const stale = { ...summary, remaining_minor: 6500 }
    expect(settlementPrefill(tx, 'reimbursement_receipt', stale, [pending]).defaultMinor).toBe(5000)
    expect(settlementPrefill(tx, 'reimbursement_receipt', stale, [{ ...pending, ledgerId: 'other' }]).defaultMinor).toBe(6500)
    expect(settlementPrefill(original, 'reimbursement_receipt', { ...summary, reimbursement_closed: true }).defaultMinor).toBe(0)
    expect(settlementPrefill({ ...tx, amount: 15 }, 'refund', null).defaultMinor).toBe(0)
  })

  it('退款按原账户 ID 识别改名，仅无 ID 的历史记录可采用唯一同名账户', () => {
    const refund = (tx: ReadTransaction, rows = accounts, book = ledger) =>
      settlementDraft(settlementPrefill(tx, 'refund', null), '', book, rows, 'me')
    expect(refund(original)).toMatchObject({ account_id: 'icbc', account_name: '工行卡' })
    const legacy = { ...original, account_id: null, account_name: '工行卡' }
    expect(refund(legacy).account_id).toBe('icbc')
    expect(refund(legacy, [bank, { ...bank, id: 'other' }]).account_id).toBe('')
    expect(refund({ ...legacy, account_id: 'deleted' }).account_id).toBe('')
    expect(refund(original, [{ ...bank, currency: 'USD' }]).account_id).toBe('')
    expect(refund(original, [{ ...bank, hidden: true }]).account_id).toBe('')
    expect(refund(original, [{ ...bank, exclude_from_total: true }],
      { ...ledger, is_shared: true, role: 'editor' }).account_id).toBe('')
  })

  it('报销账户按用户、账本和币种隔离，与原退款账户互不覆盖', () => {
    const prefill = settlementPrefill(original, 'reimbursement_receipt', null)
    const get = (rows = accounts) => settlementDraft(prefill, '', ledger, rows, 'me').account_id
    expect(get()).toBe('')
    rememberReimbursementAccount('me', 'daily', 'cny', 'cash')
    expect(get()).toBe('cash')
    expect(get([bank])).toBe('')
    expect(get([{ ...cash, hidden: true }])).toBe('')
    expect(lastReimbursementAccountId('me', 'other', 'CNY')).toBe('')
    expect(lastReimbursementAccountId('other', 'daily', 'CNY')).toBe('')
    expect(lastReimbursementAccountId('me', 'daily', 'USD')).toBe('')
    expect(settlementDraft(settlementPrefill(original, 'refund', null), '', ledger, accounts, 'me').account_id).toBe('icbc')
  })
})

describe('同分类默认账户', () => {
  it('切换分类可更换推荐，账户改名按 ID 更新，遇到已隐藏或不可用的账户清除旧推荐', () => {
    const auto = applyCategoryAccount(meal, accounts, 'icbc')
    expect(auto).toMatchObject({ accountSource: 'category', account_id: 'icbc', account_name: '工行卡' })
    expect(applyCategoryAccount(auto, [{ ...bank, name: '新卡' }], 'icbc').account_name).toBe('新卡')
    const next = applyCategoryAccount({ ...auto, category_id: 'snack' }, accounts, 'cash')
    expect(next.account_id).toBe('cash')
    expect(applyCategoryAccount(next, [{ ...cash, hidden: true }], 'cash').account_id).toBe('')
    expect(applyCategoryAccount(next, accounts, 'unknown').account_name).toBe('')
  })

  it('手动选择、手动清空和从资产指定的卡都优先于推荐', () => {
    const pinned = { ...meal, account_id: cash.id, account_name: cash.name }
    for (const draft of [pinned, { ...pinned, accountSource: 'manual' as const }, { ...meal, accountSource: 'manual' as const }]) {
      expect(applyCategoryAccount(draft, accounts, 'icbc')).toBe(draft)
    }
  })

  it('按账本、收支类型、分类和币种区分，不用于编辑、转账及关联收款', () => {
    const key = categoryAccountKey(meal, 'daily', 'CNY')
    expect(key).toBeTruthy()
    expect(categoryAccountKey(meal, 'travel', 'CNY')).not.toBe(key)
    expect(categoryAccountKey(meal, 'daily', 'USD')).not.toBe(key)
    expect(categoryAccountKey({ ...meal, tx_type: 'income' }, 'daily', 'CNY')).not.toBe(key)
    expect(categoryAccountKey({ ...meal, category_id: 'snack' }, 'daily', 'CNY')).not.toBe(key)
    expect(categoryAccountKey({ ...meal, editingId: 'edit' }, 'daily', 'CNY')).toBe('')
    expect(categoryAccountKey({ ...meal, tx_type: 'transfer' }, 'daily', 'CNY')).toBe('')
    expect(categoryAccountKey({ ...meal, financial_details: { ...defaultFinancialDetails, settlement_kind: 'refund' } }, 'daily', 'CNY')).toBe('')
  })
})
