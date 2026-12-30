import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { LocaleProvider } from '@beecount/ui'
import {
  applyCreditAllocations, defaultFinancialDetails, computeCreditCardStatementFromBalanceAndRecentRows, computeCreditCardStatementFromRows,
  type CreditCardTxInput,
} from '@beecount/web-features'
import { fetchCreditAllocations, saveCreditAllocation, type CreditAllocation } from '@beecount/api-client'
import { AccountDetailDialog } from './components/dialogs/AccountDetailDialog'
import { dictionaries } from './i18n'

vi.mock('./context/AuthContext', () => ({ useAuth: () => ({ token: 'test', profileMe: null }) }))
vi.mock('@beecount/ui', async (original) => ({
  ...await original<typeof import('@beecount/ui')>(), DialogContent: 'div',
}))

const now = new Date(2031, 2, 25, 10)
const params = { accountSyncId: 'card', initialBalance: 0, billingDay: 5, paymentDueDay: 23, now }
const billed: CreditCardTxInput = {
  account_id: 'card', tx_type: 'expense', amount: 900, happened_at: new Date(2031, 1, 10).toISOString(),
}
const payment: CreditCardTxInput = {
  id: 'payment', ledger_id: 'book', revision: 2,
  tx_type: 'transfer', amount: 500, from_account_id: 'cash', to_account_id: 'card',
  happened_at: new Date(2031, 2, 6).toISOString(),
}
const income: CreditCardTxInput = {
  ...billed, tx_type: 'income', ledger_id: 'book', id: 'refund', revision: 4, amount: 50,
  happened_at: new Date(2031, 2, 7).toISOString(),
}
const manual: CreditAllocation = {
  account_id: 'card', statement_date: '2031-03-05', rule: 'next_cycle', ledger_id: 'book',
  tx_id: 'payment', revision: 2, version: 1, amount_minor: 30000,
}
const statement = (transactions: CreditCardTxInput[]) => computeCreditCardStatementFromRows({ ...params, transactions })!
afterEach(() => vi.unstubAllGlobals())

describe('信用卡出账后还款', () => {
  it('账单 900 入卡 500，原始出账不变，剩余 400，逾期不滚动到下个月', () => {
    const transactions = [billed, payment, { ...payment, happened_at: new Date(2031, 2, 27).toISOString() }]
    const full = statement(transactions)
    const recent = computeCreditCardStatementFromBalanceAndRecentRows({
      ...params, currentBalance: 100, transactionsSinceCycleStart: transactions,
    })!
    for (const result of [full, recent]) {
      expect(result.statementDue).toBe(900)
      expect(result.appliedPayment).toBe(500)
      expect(result.remainingDue).toBe(400)
      expect(result.cycle.daysUntilDue).toBe(-2)
      expect(result.payments).toHaveLength(1)
    }
    const html = renderToStaticMarkup(<LocaleProvider dictionaries={dictionaries}>
      <AccountDetailDialog account={{
        id: 'card', name: 'Card', account_type: 'credit_card', currency: 'CNY', last_change_id: 1,
        initial_balance: 0, balance: -400, billing_day: 5, payment_due_day: 23,
      }} creditStatement={full} transactions={[]} scope="all" onScopeChange={vi.fn()} onClose={vi.fn()}
        total={0} offset={0} tags={[]} loading={false} onLoadMore={vi.fn()}/>
    </LocaleProvider>)
    expect(html).toContain('Billed 900.00 · Paid 500.00')
    expect(html).toContain('400.00 CNY')
    expect(html).toContain('Due date passed 2d ago')
    expect(html).toContain('/app/reconciliation?account=card')
  })

  it.each([
    { is_repayment: false }, { debt_kind: 'borrow' as const },
  ])('普通转入/借贷只影响余额，不抵扣账单或沿用历史分配 %o', (flags) => {
    const transfer = { ...payment, financial_details: { ...defaultFinancialDetails, ...flags } }
    const transactions = [
      { ...transfer, id: 'before', amount: 50, happened_at: new Date(2031, 0, 1).toISOString() },
      billed,
      { ...transfer, id: 'cycle', amount: 300, happened_at: billed.happened_at },
      transfer,
    ]
    const recent = computeCreditCardStatementFromBalanceAndRecentRows({
      ...params, currentBalance: -50, transactionsSinceCycleStart: transactions.slice(1),
    })!
    for (const result of [statement(transactions), recent]) {
      expect(result).toMatchObject({ openingBalance: 50, repayment: 0, statementDue: 850, appliedPayment: 0,
        remainingDue: 850, excessPayment: 0, isPaidOff: false, payments: [] })
      expect(applyCreditAllocations(result, [manual]).remainingDue).toBe(850)
    }
  })

  it.each([true, null, undefined])('保留信用卡还款的本期、出账后及手工分配规则 %s', (is_repayment) => {
    const transfer = { ...payment, financial_details: { ...defaultFinancialDetails, is_repayment } }
    const cycle = { ...transfer, id: 'cycle', amount: 100, happened_at: billed.happened_at }
    const result = statement([billed, cycle, transfer])
    expect(result).toMatchObject({ repayment: 100, statementDue: 800, appliedPayment: 500, remainingDue: 300 })
    expect(applyCreditAllocations(result, [manual]).remainingDue).toBe(500)
  })

  it('允许部分划入本期、手动纳入退款，版本变更取消历史分配并提醒核实', () => {
    const original = statement([billed, payment, income])
    expect(original.remainingDue).toBe(400)
    const adjusted = applyCreditAllocations(original, [
      manual, { ...manual, tx_id: 'refund', revision: 4, amount_minor: 5000 },
    ])
    expect(adjusted.statementDue).toBe(900)
    expect(adjusted.appliedPayment).toBe(350)
    expect(adjusted.remainingDue).toBe(550)
    const stale = applyCreditAllocations(original, [{ ...manual, revision: 1 }])
    expect(stale.remainingDue).toBe(400)
    expect(stale.payments[0].stale).toBe(true)
    for (const mismatch of [{ account_id: 'other' }, { ledger_id: 'other' }, { statement_date: '2031-02-05' }]) {
      expect(applyCreditAllocations(original, [{ ...manual, ...mismatch }]).remainingDue).toBe(400)
    }
  })

  it('溢缴不展示负待还，手续费仅计入实际转出方', () => {
    const overpaid = statement([billed, { ...payment, amount: 930 }])
    expect(overpaid.remainingDue).toBe(0)
    expect(overpaid.isPaidOff).toBe(true)
    expect(overpaid.excessPayment).toBe(30)
    const transfer: CreditCardTxInput = {
      ...payment, from_account_id: 'card', to_account_id: 'cash', happened_at: billed.happened_at,
      financial_details: { fee_minor: 200, fee_mode: 'added', discount_minor: 50, reimbursable: false },
    }
    expect(statement([transfer]).statementDue).toBe(501.5)
  })

  it('按本地账单日读取分配、保存时明确修订号与账户', async () => {
    const request = vi.fn().mockResolvedValueOnce(Response.json([manual])).mockResolvedValueOnce(Response.json(manual))
    vi.stubGlobal('fetch', request)
    await fetchCreditAllocations('test', '2031-03-05')
    expect(request.mock.calls[0][0]).toContain('credit-allocations?since=2031-03-05')
    await saveCreditAllocation('test', { ...manual, offset_minutes: 480 })
    expect(JSON.parse(request.mock.calls[1][1].body)).toEqual({ ...manual, offset_minutes: 480 })
  })
})
