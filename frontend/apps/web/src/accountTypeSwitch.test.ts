import { describe, expect, it } from 'vitest'
import { accountDefaults, switchAccountFormType } from '@beecount/web-features'

describe('switchAccountFormType', () => {
  it('converts negative asset balance to positive debt when switching to credit_card', () => {
    const form = {
      ...accountDefaults(),
      editingId: 'acc_huabei',
      name: '蚂蚁花呗',
      account_type: 'alipay',
      currency: 'CNY',
      initial_balance: '-954.89',
      credit_balance_state: 'debt' as const,
    }

    const asCredit = switchAccountFormType(form, 'credit_card')
    expect(asCredit.account_type).toBe('credit_card')
    expect(asCredit.initial_balance).toBe('954.89')
    expect(asCredit.credit_balance_state).toBe('debt')

    // Round-trip back to asset restores negative signed balance
    const backToAlipay = switchAccountFormType(asCredit, 'alipay')
    expect(backToAlipay.account_type).toBe('alipay')
    expect(backToAlipay.initial_balance).toBe('-954.89')
  })

  it('converts positive asset balance to overpayment when switching to credit_card', () => {
    const form = {
      ...accountDefaults(),
      editingId: 'acc_pos',
      account_type: 'other',
      currency: 'CNY',
      initial_balance: '200.50',
      credit_balance_state: 'debt' as const,
    }

    const asCredit = switchAccountFormType(form, 'credit_card')
    expect(asCredit.initial_balance).toBe('200.50')
    expect(asCredit.credit_balance_state).toBe('overpayment')

    const backToOther = switchAccountFormType(asCredit, 'other')
    expect(backToOther.initial_balance).toBe('200.50')
  })

  it('keeps zero balance as debt with 0.00 across asset and liability switches', () => {
    const form = {
      ...accountDefaults(),
      editingId: 'acc_zero',
      account_type: 'alipay',
      currency: 'CNY',
      initial_balance: '0.00',
      credit_balance_state: 'overpayment' as const,
    }

    const asLoan = switchAccountFormType(form, 'loan')
    expect(asLoan.initial_balance).toBe('0.00')
    expect(asLoan.credit_balance_state).toBe('debt')

    const backToCash = switchAccountFormType(asLoan, 'cash')
    expect(backToCash.initial_balance).toBe('0.00')
  })

  it('clears credit card and bank fields appropriately when switching types', () => {
    const form = {
      ...accountDefaults(),
      editingId: 'acc_cc',
      account_type: 'credit_card',
      currency: 'CNY',
      initial_balance: '100.00',
      credit_balance_state: 'debt' as const,
      credit_limit: '20000',
      billing_day: '15',
      payment_due_day: '5',
      billing_day_rule: 'current_cycle' as const,
      bank_name: 'CMB',
      card_last_four: '1234',
    }

    // credit_card -> bank_card clears credit card fields but preserves bank metadata
    const asBank = switchAccountFormType(form, 'bank_card')
    expect(asBank.initial_balance).toBe('-100.00')
    expect(asBank.credit_limit).toBe('')
    expect(asBank.billing_day).toBe('')
    expect(asBank.payment_due_day).toBe('')
    expect(asBank.billing_day_rule).toBe('next_cycle')
    expect(asBank.bank_name).toBe('CMB')
    expect(asBank.card_last_four).toBe('1234')

    // bank_card -> alipay clears bank metadata too
    const asAlipay = switchAccountFormType(asBank, 'alipay')
    expect(asAlipay.bank_name).toBe('')
    expect(asAlipay.card_last_four).toBe('')
  })
})
