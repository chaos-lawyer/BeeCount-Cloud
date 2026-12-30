import { describe, expect, it } from 'vitest'
import type { ReadAccount, ReadTransaction } from '@beecount/api-client'
import { defaultFinancialDetails, financialAmounts, transactionEditDraft, transactionLinks, txDefaults } from '@beecount/web-features'
import {
  copyTransactionDraft, nextTransactionDraft, sameTransferAccount, setTransferDestination, transferRepayment, transactionAmounts, swapTransferAccounts, switchTransactionMode, type TransactionModeMemory,
} from '../../../packages/web-features/src/lib/transactionEditor'

const account = (id: string, name: string): ReadAccount => ({
  id, name, account_type: 'cash', currency: 'CNY', initial_balance: 0, last_change_id: 1,
})

const expense: ReadTransaction = {
  id: 'original', revision: 47, ledger_id: 'trip', tx_index: 0, tx_type: 'expense',
  amount: 11, happened_at: '2026-08-15T02:14:45Z', note: '  茶  ',
  category_id: 'tea', category_name: '饮料', category_kind: 'expense',
  account_name: '现金', account_id: 'cash', from_account_name: null, to_account_name: null,
  tags_list: ['出差'], tags: '出差', attachments: [{ fileName: 'ticket.png' }],
  last_change_id: 50, exclude_from_budget: true,
  financial_details: { ...defaultFinancialDetails, discount_minor: 100, reimbursable: true },
}

describe('交易页和全局编辑器共享的草稿', () => {
  it('保留原账本、交易版本、秒、原价、报销和附件', () => {
    const form = transactionEditDraft(expense)
    expect(form).toMatchObject({
      editingId: 'original', editingRevision: 47, editingLedgerId: 'trip',
      amount: '12.00', note: expense.note, happened_at: expense.happened_at,
      attachments: expense.attachments, financial_details: expense.financial_details,
    })
    expect(financialAmounts(form)?.amount).toBe(11)
  })

  it('按稳定 ID 匹配已改名账户，保留标签引用和缺失字典中的历史引用', () => {
    const form = transactionEditDraft(expense)
    const links = transactionLinks(form, [account('cash', '旅行备用金'), account('other', '现金')], [], [])
    expect(links).toMatchObject({
      account_id: 'cash', account_name: '旅行备用金', category_id: 'tea',
      from_account_id: null, to_account_id: null,
    })
    expect(transactionLinks(form, [account('other', '现金')], [], []).account_id).toBe('cash')
  })

  it('只修改备注时不动原有标签 ID，修改或清空标签时才同时写入名称和 ID', () => {
    const form = transactionEditDraft({ ...expense, tag_ids: ['historical'] })
    const preserved = transactionLinks({ ...form, note: '新备注' }, [], [], [])
    expect(preserved).not.toHaveProperty('tags')
    expect(preserved).not.toHaveProperty('tag_ids')
    const tags = [{ id: 'business', name: '公务', color: null, last_change_id: 1 }]
    expect(transactionLinks({ ...form, tags: ['公务'] }, [], [], tags))
      .toMatchObject({ tags: ['公务'], tag_ids: ['business'] })
    expect(transactionLinks({ ...form, tags: [] }, [], [], tags)).toMatchObject({ tags: null, tag_ids: null })
  })

  it('支出带入转出账户，转账互换后按方向带回账户和原分类', () => {
    const memory: TransactionModeMemory = {}
    const form = transactionEditDraft(expense)
    const transfer = switchTransactionMode(form, 'transfer', memory)
    expect(transfer).toMatchObject({
      from_account_id: 'cash', from_account_name: '现金', to_account_name: '',
      category_id: '', account_name: '', financial_details: null, exclude_from_budget: false,
    })
    const swapped = swapTransferAccounts({ ...transfer, to_account_id: 'bank', to_account_name: '银行卡' })
    expect(transactionLinks(swapped, [], [], [])).toMatchObject({
      from_account_id: 'bank', to_account_id: 'cash', account_id: null, category_id: null,
    })
    const back = switchTransactionMode({ ...swapped, note: '旅行' }, 'expense', memory)
    expect(back).toMatchObject({
      category_id: 'tea', account_id: 'bank', account_name: '银行卡', note: '旅行',
      exclude_from_budget: true, financial_details: expense.financial_details,
      amount: form.amount, tags: form.tags, attachments: form.attachments, happened_at: form.happened_at,
    })
  })

  it('收入带入转入账户，避免转账两端相同，不复用其他币种的账户', () => {
    const memory: TransactionModeMemory = {}
    const form = { ...txDefaults(), tx_type: 'transfer' as const, from_account_id: 'a', from_account_name: 'A',
      to_account_id: 'b', to_account_name: 'B', currency: 'USD' }
    const income = switchTransactionMode(form, 'income', memory)
    expect(income.account_id).toBe('b')
    const next = switchTransactionMode({ ...income, account_id: 'a', account_name: 'A' }, 'transfer', memory)
    expect(next).toMatchObject({ from_account_name: '', to_account_id: 'a' })
    expect(sameTransferAccount({ ...form, to_account_id: 'a' })).toBe(true)
    expect(switchTransactionMode({ ...income, currency: 'CNY', account_id: 'c', account_name: 'C' }, 'transfer', memory))
      .toMatchObject({ from_account_name: '', to_account_id: 'c' })
  })

  it('收支切换隔离分类和优惠，切回保留修改', () => {
    const memory: TransactionModeMemory = {}
    const income = switchTransactionMode(transactionEditDraft(expense), 'income', memory)
    expect(income).toMatchObject({ category_id: '', financial_details: null, exclude_from_budget: false })
    const back = switchTransactionMode({ ...income, amount: '30' }, 'expense', memory)
    expect(back).toMatchObject({ category_id: 'tea', amount: '30', financial_details: expense.financial_details })
  })

  it('有原单的退款和借贷还款不可切换类型', () => {
    const refund = { ...txDefaults(), tx_type: 'income' as const,
      financial_details: { ...defaultFinancialDetails, settlement_kind: 'refund' as const, original_transaction_id: 'expense' } }
    const debt = { ...txDefaults(), tx_type: 'transfer' as const,
      financial_details: { ...defaultFinancialDetails, debt_kind: 'repay' as const, debt_origin_id: 'debt' } }
    expect(switchTransactionMode(refund, 'expense', {})).toBe(refund)
    expect(switchTransactionMode(debt, 'income', {})).toBe(debt)
  })
})

it('拆分、分摊均须匹配实付，单次扣账，不丢退款优先项', () => {
  const details = {
    ...defaultFinancialDetails, discount_minor: 200, payer: '甲',
    refund_category_id: 'meals',
    splits: [
      { category_id: 'home', category_name: '日用品', amount_minor: 9800 },
      { category_id: 'meals', category_name: '餐饮', amount_minor: 3000 },
    ],
    shares: [{ name: '甲', amount_minor: 6400 }, { name: '乙', amount_minor: 6400 }],
  }
  const form = transactionEditDraft({ ...expense, amount: 128, financial_details: details })
  expect(form.amount).toBe('130.00')
  expect(financialAmounts(form)).toEqual({ amount: 128, debit: 128, details })
  expect(financialAmounts({ ...form, amount: '129.99' })).toBeNull()
  expect(financialAmounts({ ...form, financial_details: { ...details, shares: details.shares.slice(1) } })).toBeNull()
  expect(financialAmounts({ ...form, financial_details: { ...details, refund_category_id: 'stale' } })).toBeNull()
  expect(financialAmounts({ ...form, tx_type: 'transfer' })).toBeNull()
})

describe('交易页的复制操作', () => {
  it('复制为新草稿，保留金额、分类、账户、标签和调整，但清空版本和附件', () => {
    const draft = copyTransactionDraft(expense)
    expect(draft).toMatchObject({
      editingId: null, amount: '12.00', note: expense.note, account_id: 'cash', category_id: 'tea',
      tags: ['出差'], original_currency: '', exclude_from_budget: true, attachments: [],
      financial_details: { discount_minor: 100, reimbursement_closed: false },
    })
    expect(draft?.editingRevision).toBeUndefined()
    expect(draft?.editingLedgerId).toBeUndefined()
    expect(draft?.happened_at).not.toBe(expense.happened_at)
    expect(expense.attachments).toHaveLength(1)
  })

  it('关联还款、退款和批量报销不能变成新的关联流水', () => {
    for (const link of [{ original_transaction_id: 'x' }, { debt_origin_id: 'x' }, { reimbursement_batch_id: 'x' }]) {
      expect(copyTransactionDraft({ ...expense, financial_details: { ...defaultFinancialDetails, ...link } })).toBeNull()
    }
    expect(copyTransactionDraft({ ...expense, reimbursement_group: [{ ...expense, ledger_id: 'trip', ledger_name: 'Trip', created_by_user_id: null, created_by_email: null }] })).toBeNull()
  })
})

describe('转账的还款标记', () => {
  const bank = account('bank', '银行卡')
  const credit = { ...account('credit', '信用卡'), account_type: 'credit_card' }
  const otherCard = { ...account('other', '另一张卡'), account_type: 'credit_card' }
  const accounts = [bank, credit, otherCard]
  const form = { ...txDefaults(), tx_type: 'transfer' as const, amount: '100',
    from_account_id: bank.id, from_account_name: bank.name, to_account_id: credit.id, to_account_name: credit.name }
  const ordinary = { ...form, financial_details: { ...defaultFinancialDetails, is_repayment: false } }

  it('按目标账户类型默认，未知 ID 不按同名账户推断', () => {
    expect(transactionAmounts(form, accounts)?.details?.is_repayment).toBe(true)
    expect(transactionAmounts(swapTransferAccounts(form), accounts)?.details?.is_repayment).toBe(false)
    expect(transactionAmounts({ ...form, to_account_id: 'missing' }, accounts)?.details).toBeNull()
    expect(transferRepayment({ ...form, to_account_id: undefined }, accounts)).toBe(true)
    expect(transferRepayment({ ...form, to_account_id: undefined }, [...accounts, { ...credit, id: 'dup' }])).toBeUndefined()
  })

  it('同目标选卡保留手动选择，更换、对调或切换模式带入新目标后重置', () => {
    expect(transactionAmounts(setTransferDestination(ordinary, { ...credit, name: '改名' }), accounts)?.details?.is_repayment).toBe(false)
    expect(transferRepayment(setTransferDestination(ordinary, otherCard), accounts)).toBe(true)
    const manual = { ...swapTransferAccounts(form), financial_details: { ...defaultFinancialDetails, is_repayment: true } }
    expect(transactionAmounts(manual, accounts)?.details?.is_repayment).toBe(true)
    expect(transferRepayment(swapTransferAccounts({ ...form, financial_details: manual.financial_details }), accounts)).toBe(false)
    const memory: TransactionModeMemory = {}
    const income = switchTransactionMode(ordinary, 'income', memory)
    expect(income.financial_details).toBeNull()
    expect(transferRepayment(switchTransactionMode(income, 'transfer', memory), accounts)).toBe(false)
    const changed = { ...income, account_id: otherCard.id, account_name: otherCard.name }
    expect(transferRepayment(switchTransactionMode(changed, 'transfer', memory), accounts)).toBe(true)
  })

  it.each([true, false])('编辑、复制和再记保留 %s，手续费和优惠照常计算', (is_repayment) => {
    const tx = { ...expense, tx_type: 'transfer' as const, amount: 98, to_account_id: credit.id,
      to_account_name: credit.name, to_account_type: credit.account_type,
      financial_details: { ...defaultFinancialDetails, is_repayment, fee_mode: 'deducted' as const,
        fee_minor: 200, discount_minor: 50 } }
    for (const draft of [transactionEditDraft(tx), copyTransactionDraft(tx)!]) {
      expect(draft.amount).toBe('100.00')
      expect(transactionAmounts(draft, accounts)).toMatchObject({ amount: 98, debit: 99.5, details: { is_repayment } })
      expect(nextTransactionDraft(draft).financial_details).toEqual({ ...defaultFinancialDetails, is_repayment })
    }
  })

  it('借贷本金不能同时提交还款标记，旧信用卡转账在加载账户前也有默认值', () => {
    const debt = { ...form, financial_details: { ...defaultFinancialDetails, is_repayment: true, debt_kind: 'repay' as const } }
    expect(transferRepayment(debt, accounts)).toBeUndefined()
    expect(transactionAmounts(debt, accounts)?.details).toEqual({ ...defaultFinancialDetails, debt_kind: 'repay' })
    const old = transactionEditDraft({ ...expense, tx_type: 'transfer', to_account_type: 'credit_card', financial_details: null })
    expect(transferRepayment(old, [])).toBe(true)
  })
})
