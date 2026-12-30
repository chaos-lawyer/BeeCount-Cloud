import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { LocaleProvider } from '@beecount/ui'
import {
  applyCreditAllocations, applyCreditStatementDecision, defaultFinancialDetails,
  computeCreditCardStatementFromBalanceAndRecentRows, computeCreditCardStatementFromRows,
  type CreditCardTxInput,
} from '@beecount/web-features'
import {
  fetchCreditAllocations, saveCreditAllocation, saveCreditStatement, type CreditAllocation,
  type CreditStatementDecision, type WorkspaceAccount,
} from '@beecount/api-client'
import { AccountDetailDialog } from './components/dialogs/AccountDetailDialog'
import { statementAmountMinor } from './components/dialogs/CreditStatementEditor'
import { loadCreditCardStatement, loadCreditCardStatementsBatch } from './lib/creditStatementLoader'
import { dueCandidates } from './lib/homeMetrics'
import { dictionaries } from './i18n'

vi.mock('./context/AuthContext', () => ({ useAuth: () => ({ token: 'test', sessionUserId: 'owner', profileMe: null }) }))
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

const decision: CreditStatementDecision = {
  account_id: 'card', statement_date: '2031-03-05', rule: 'next_cycle',
  amount_minor: 127467, confirmed_paid: false, version: 7,
  candidate: { statement_id: 'bank-statement', bank: 'Demo Bank', amount_minor: 100495 },
}
const freshCard: WorkspaceAccount = {
  id: 'card', name: 'Card', account_type: 'credit_card', currency: 'CNY', last_change_id: 1,
  initial_balance: 0, balance: 0, billing_day: 5, payment_due_day: 23, tx_count: 0,
  ledger_id: null, ledger_name: null, created_by_user_id: null, created_by_email: null,
}

describe('信用卡实际账单与还清确认', () => {
  it('按卡、出账日和账单日规则隔离。候选只供选择，清除后仍保留版本', () => {
    const estimated = statement([billed, payment])
    const result = applyCreditStatementDecision(estimated, [
      { ...decision, account_id: 'other' }, { ...decision, statement_date: '2031-02-05' },
      { ...decision, rule: 'current_cycle' }, { ...decision, amount_minor: null, version: 8 },
    ])
    expect(result).toMatchObject({ statementDue: 900, remainingDue: 400, decision: { version: 8, candidate: decision.candidate } })
    expect(applyCreditStatementDecision(estimated, [{ ...decision, amount_minor: 0 }])).toMatchObject({
      statementDue: 0, isPaidOff: true, remainingDue: 0, excessPayment: 500, estimatedDue: 900,
    })
  })

  it('只替换原始出账，保留估算、手工分配及已还；确认与撤销不会虚增还款', () => {
    const original = statement([billed, payment, income])
    const actual = applyCreditStatementDecision(applyCreditAllocations(original, [manual]), [decision])
    expect(actual).toMatchObject({
      statementDue: 1274.67, estimatedDue: 900, appliedPayment: 300, remainingDue: 974.67, isPaidOff: false,
    })
    const paid = applyCreditStatementDecision(actual, [{ ...decision, confirmed_paid: true }])
    expect(paid).toMatchObject({ appliedPayment: 300, remainingDue: 0, isPaidOff: true, excessPayment: 0 })
    expect(applyCreditAllocations(paid, [])).toMatchObject({ appliedPayment: 500, remainingDue: 0, isPaidOff: true })
    expect(applyCreditStatementDecision(paid, [decision])).toEqual(actual)
    expect(applyCreditStatementDecision(paid, [{ ...decision, confirmed_paid: true, amount_minor: null }]))
      .toMatchObject({ statementDue: 900, appliedPayment: 300, remainingDue: 0, isPaidOff: true })
    expect(applyCreditStatementDecision(paid, [])).toMatchObject({ statementDue: 900, remainingDue: 600 })
    expect(original).toMatchObject({ statementDue: 900, remainingDue: 400 })
  })

  it('批量读取一次确认，无流水新卡可录入并提醒，隐藏卡和未录入新卡不提示', async () => {
    const cards = [freshCard, { ...freshCard, id: 'empty' }, { ...freshCard, id: 'hidden', hidden: true }]
    const request = vi.fn(async (url: string) => Response.json(
      url.includes('/workspace/transactions') ? { items: [], total: 0 } : url.includes('credit-statements') ? [decision] : [],
    ))
    vi.stubGlobal('fetch', request)
    expect(dueCandidates(cards, now).map(c => c.id)).toEqual(['card', 'empty'])
    const result = await loadCreditCardStatementsBatch('test', cards, now)
    expect(Object.keys(result)).toEqual(['card'])
    expect(result.card).toMatchObject({ hasHistory: false, statementDue: 1274.67, remainingDue: 1274.67 })
    expect(request).toHaveBeenCalledTimes(3)
    expect(request.mock.calls.some(([path]) => path.includes('credit-statements?since=2031-02-01'))).toBe(true)
    expect(await loadCreditCardStatement('test', freshCard, now, [], [])).toMatchObject({ hasHistory: false })
  })

  it('首页当前账本没有交易且余额等于期初，仍需扣除其他账本已还金额', async () => {
    const request = vi.fn().mockResolvedValue(Response.json({ items: [{ ...billed, amount: 500 }, payment], total: 2 }))
    vi.stubGlobal('fetch', request)
    const result = await loadCreditCardStatement('test', freshCard, now, [], [decision])
    expect(result).toMatchObject({ statementDue: 1274.67, appliedPayment: 500, remainingDue: 774.67 })
  })

  it('断网不可把读取失败解释成没有确认，提交时携带版本和明确采用的银行账单', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')))
    await expect(loadCreditCardStatement('test', freshCard, now)).rejects.toThrow('offline')
    await expect(loadCreditCardStatementsBatch('test', [freshCard], now)).rejects.toThrow('offline')
    const request = vi.fn().mockResolvedValue(Response.json(decision))
    vi.stubGlobal('fetch', request)
    const { candidate, ...saved } = decision
    const body = { ...saved, bank_statement_id: candidate!.statement_id, amount_minor: candidate!.amount_minor }
    await saveCreditStatement('test', body)
    expect(request.mock.calls[0][0]).toContain('/reconciliation/credit-statements')
    expect(request.mock.calls[0][1].method).toBe('PUT')
    expect(JSON.parse(request.mock.calls[0][1].body)).toEqual(body)
  })

  it('整数分校验，0 元与清除不同', () => {
    expect(['0', '0.01', '10.1', '1274.67'].map(statementAmountMinor)).toEqual([0, 1, 1010, 127467])
    for (const invalid of ['', '1e4', '-1', '1.001', '90071992547409.92']) expect(statementAmountMinor(invalid)).toBeNull()
  })

  it('隐藏金额时不渲染实际金额、估算、银行候选和确认操作', () => {
    const render = (hidden: boolean) => {
      vi.stubGlobal('localStorage', { getItem: (key: string) => hidden && key === 'beecount.hideAmounts:owner' ? '1' : null })
      return renderToStaticMarkup(<LocaleProvider dictionaries={dictionaries}>
        <AccountDetailDialog account={freshCard} creditStatement={applyCreditStatementDecision(statement([billed, payment]), [decision])}
          transactions={[]} scope="all" onScopeChange={vi.fn()} onClose={vi.fn()}
          total={0} offset={0} tags={[]} loading={false} onLoadMore={vi.fn()} />
      </LocaleProvider>)
    }
    const visible = render(false)
    const masked = render(true)
    for (const item of ['1,274.67', '774.67', '900.00', 'Use bank statement', 'Mark this statement as paid']) {
      expect(visible).toContain(item)
      expect(masked).not.toContain(item)
    }
    expect(masked).not.toContain('Demo Bank')
  })
})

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
