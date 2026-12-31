import { afterEach, expect, it, vi } from 'vitest'
import {
  configureHttp, fetchWorkspaceTransactions, readReimbursementBatch, reimburseTransactions, updateReimbursementBatch,
  type ReadAccount, type ReadTransaction, type ReimbursementReceipt,
} from '@beecount/api-client'
import { isoToDatetimeLocal } from '@beecount/web-features'
import {
  hasPendingReimbursement, makeAllocations, makeReimbursementUpdate, maxBatchSize, outstandingMinor, prepareReimbursementEdit,
} from './lib/reimbursementBatch'
import type { Operation } from './local/db'

const expense = {
  id: 'fare', amount: 10.11, revision: 5,
  settlement_totals: { reimbursement_minor: 401, refund_minor: 200 }
} as ReadTransaction
const rows = [expense, { ...expense, id: 'tea', revision: 14, amount: 9.12 }]

afterEach(() => {
  configureHttp({})
  vi.unstubAllGlobals()
})

it('uses integer cents and accounts for all previous refunds and reimbursements', () => {
  expect(outstandingMinor(expense)).toBe(410)
  expect(outstandingMinor({ ...expense, amount: 5 })).toBe(0)
  expect(makeAllocations(rows, new Map([['fare','4.1'],['tea','3.21']]))).toEqual({
    total: 731,
    allocations: [
      { original_transaction_id: 'fare', expected_revision: 5, remaining_minor: 410, amount_minor: 410 },
      { original_transaction_id: 'tea', expected_revision: 14, remaining_minor: 311, amount_minor: 321 }
    ],
  })
})

it('uses each selected balance until overridden and restores it when cleared', () => {
  const amounts = new Map([['fare', ''], ['tea', '']])
  const defaults = makeAllocations(rows, amounts)
  expect(defaults).toEqual({
    total: 721,
    allocations: [
      { original_transaction_id: 'fare', expected_revision: 5, remaining_minor: 410, amount_minor: 410 },
      { original_transaction_id: 'tea', expected_revision: 14, remaining_minor: 311, amount_minor: 311 },
    ],
  })
  amounts.set('fare', '2.04')
  expect(makeAllocations(rows, amounts)?.total).toBe(515)
  amounts.set('fare', '')
  expect(makeAllocations(rows, amounts)).toEqual(defaults)
  amounts.delete('fare')
  expect(makeAllocations(rows, amounts)?.total).toBe(311)
})

it('rejects whitespace, invalid precision, non-positive and unsafe amounts', () => {
  for (const amount of ['-1', '0', '0.00', '1e3', '1.234', ' ', ' 5 ', 'abc', '9007199254740993']) {
    expect(makeAllocations(rows, new Map([['fare', amount]]))).toBeNull()
  }
})

it('keeps revision, stale row, duplicate and batch size guards for default amounts', () => {
  const selected = new Map([['fare', '']])
  expect(makeAllocations([{ ...expense, revision: undefined }], selected)).toBeNull()
  expect(makeAllocations([{ ...expense, amount: 6.01 }], selected)).toBeNull()
  expect(makeAllocations(rows, new Map([['missing', '']]))).toBeNull()
  expect(makeAllocations([expense, expense], selected)).toBeNull()
  const many = Array.from({ length: maxBatchSize + 1 }, (_, i) => ({ ...expense, id: String(i) }))
  expect(makeAllocations(many, new Map(many.map(row => [row.id, ''])))).toBeNull()
})

it('opts into grouped pagination explicitly and sends one idempotent request', async () => {
  const http = vi.fn().mockImplementation(() => Promise.resolve(Response.json({ items: [], total: 0 })))
  vi.stubGlobal('fetch', http)
  await fetchWorkspaceTransactions('token', { groupReimbursements: true })
  expect(http.mock.calls[0][0]).toContain('group_reimbursements=true')
  const plan = makeAllocations(rows, new Map([['fare', '4.10'],['tea','2.00']]))!
  await reimburseTransactions('token', 'a/b', {
    base_change_id: 3, account_id: 'bank', account_name: 'Bank', currency: 'CNY',
    happened_at: '2026-04-01T01:00:00Z', allocations: plan.allocations,
  }, 'unique-key')
  expect(http.mock.calls[1][0]).toContain('/a%2Fb/reimbursements')
  const init = http.mock.calls[1][1]
  expect(init.headers['Idempotency-Key']).toBe('unique-key')
  expect(JSON.parse(init.body).allocations).toHaveLength(2)
})

function receipt(id: string, revision: number, amount: number, remaining: number): ReimbursementReceipt {
  return {
    id, ledger_id: 'book', tx_type: 'income', amount, revision, remaining_minor: remaining, last_change_id: 50,
    account_id: 'cash', account_name: 'Cash', happened_at: '2026-01-08T14:05:17.123Z', currency_code: 'USD',
    financial_details: {
      original_transaction_id: 'expense-' + id, settlement_kind: 'reimbursement_receipt', reimbursement_batch_id: 'batch',
    },
    settlement_original: { id: 'expense-' + id, amount: 20, currency_code: 'USD', happened_at: '2025-12-04T12:23:12Z' },
  } as ReimbursementReceipt
}
const first = receipt('one', 3, 5.12, 600)
const second = receipt('two', 9, 7, 0)
const edit = (a = first, b = second) => prepareReimbursementEdit([a, b], 'book', 'one', 'CNY')

it('按实际到账回填账户、时间和金额，保留零待收的到账与历史折算', () => {
  const batch = edit()!
  expect(batch.accountId).toBe('cash')
  expect(batch.time).toBe(isoToDatetimeLocal(first.happened_at))
  expect([...batch.amounts]).toEqual([['one', '5.12'], ['two', '7.00']])
  const plan = makeReimbursementUpdate(batch, batch.amounts, { id: 'cash', name: 'Cash' } as ReadAccount, batch.time)!
  expect(plan.changed).toBe(false)
  expect(plan.total).toBe(1212)
  expect(plan.payload).toEqual({
    base_change_id: 50, reimbursement_batch_id: 'batch', currency: 'USD',
    account_id: null, account_name: null, happened_at: null,
    allocations: [
      { receipt_id: 'one', original_transaction_id: 'expense-one', expected_revision: 3, remaining_minor: 600, amount_minor: 512 },
      { receipt_id: 'two', original_transaction_id: 'expense-two', expected_revision: 9, remaining_minor: 0, amount_minor: 700 },
    ],
  })
})

it('同批不同账户、时间默认逐笔保留，只调整指定金额，拒绝空值和漏单', () => {
  const batch = edit(first, { ...second, account_id: 'bank', happened_at: '2026-02-01T01:12:31Z' })!
  expect(batch.time).toBe('')
  expect(batch.accountId).toBe('')
  const amounts = new Map(batch.amounts).set('one', '6.78')
  const plan = makeReimbursementUpdate(batch, amounts, undefined, '')!
  expect(plan).toMatchObject({ changed: true, total: 1378, payload: { account_id: null, account_name: null, happened_at: null } })
  expect(plan.allocations.map(a => a.amount_minor)).toEqual([678, 700])
  for (const text of ['', '0', '-3', '1.345', '5e9']) {
    expect(makeReimbursementUpdate(batch, amounts.set('one', text), undefined, '')).toBeNull()
  }
  amounts.delete('one')
  expect(makeReimbursementUpdate(batch, amounts, undefined, '')).toBeNull()
})

it('编辑器省略零秒时，仅改账户不覆盖各笔原来的毫秒，也不把原金额视为变化', () => {
  const batch = edit(
    { ...first, happened_at: '2026-01-08T14:05:00.123Z' },
    { ...second, happened_at: '2026-01-08T14:05:00.789Z' },
  )!
  const time = batch.time.slice(0, 16)
  const amounts = new Map(batch.amounts).set('two', '7')
  expect(makeReimbursementUpdate(batch, amounts, undefined, time)?.changed).toBe(false)
  expect(makeReimbursementUpdate(batch, amounts, { id: 'card', name: 'Card' } as ReadAccount, time)).toMatchObject({
    changed: true, payload: { account_id: 'card', happened_at: null },
  })
})

it('旧批次同秒同收款账户且原单不同才能修改，拒绝混入其他账本、币种、批次或缺失修订', () => {
  const legacy = (row: ReimbursementReceipt) => ({
    ...row, financial_details: { ...row.financial_details!, reimbursement_batch_id: null },
  })
  const a = legacy(first)
  const b = legacy(second)
  expect(edit(a, b)?.batchId).toBeNull()
  expect(edit(a, { ...b, account_id: 'other' })).toBeNull()
  expect(edit(a, { ...b, happened_at: '2026-01-08T14:05:18Z' })).toBeNull()
  expect(edit(a, second)).toBeNull()
  expect(edit(first, { ...second, ledger_id: 'other' })).toBeNull()
  expect(edit(first, { ...second, currency_code: 'EUR' })).toBeNull()
  expect(edit(first, { ...second, revision: undefined })).toBeNull()
  expect(edit(first, { ...first, id: 'two' })).toBeNull()
  expect(edit(first, { ...second, settlement_original: null })).toBeNull()
  expect(prepareReimbursementEdit([first], 'book', 'one', 'CNY')).toBeNull()
})

it('原单、到账或关联退款仍在本地写入队列时，阻止跨过这些修改', () => {
  const batch = edit()!
  const operation = (target: string, ledgerId = 'book') => ({ ledgerId, target, body: {} } as Operation)
  expect(hasPendingReimbursement(batch, [operation('one')])).toBe(true)
  expect(hasPendingReimbursement(batch, [operation('expense-two')])).toBe(true)
  expect(hasPendingReimbursement(batch, [{ ...operation('refund'), body: {
    base_change_id: 5, financial_details: { ...first.financial_details!, settlement_kind: 'refund' },
  } }])).toBe(true)
  expect(hasPendingReimbursement(batch, [operation('two', 'other'), operation('another')])).toBe(false)
})

it('优先读副本，冲突后重新读整批，通过一次幂等 PATCH 修改并通知本地副本刷新', async () => {
  const local = { read: vi.fn().mockResolvedValue([first, second]), changed: vi.fn(), transaction: vi.fn() }
  configureHttp({ local, accessToken: 'token', refreshToken: vi.fn() })
  const http = vi.fn().mockResolvedValueOnce(Response.json([first, second])).mockResolvedValueOnce(Response.json({}))
  vi.stubGlobal('fetch', http)
  const rows = await readReimbursementBatch('token', 'book', 'one')
  expect(rows).toEqual([first, second])
  expect(http).not.toHaveBeenCalled()
  await readReimbursementBatch('token', 'book', 'one', undefined, true)
  expect(http.mock.calls[0][0]).toContain('/read/ledgers/book/reimbursements/one')
  const batch = edit()!
  const time = '2026-01-09T14:12:08'
  const plan = makeReimbursementUpdate(batch, batch.amounts, { id: 'bank', name: 'Bank' } as ReadAccount, time)!
  expect(plan.changed).toBe(true)
  await updateReimbursementBatch('token', 'book', plan.payload, 'key')
  expect(http).toHaveBeenCalledTimes(2)
  const [path, init] = http.mock.calls[1]
  expect(path).toContain('/write/ledgers/book/reimbursements')
  expect(init).toMatchObject({ method: 'PATCH', headers: { 'Idempotency-Key': 'key' } })
  expect(JSON.parse(init.body)).toMatchObject({
    account_id: 'bank', account_name: 'Bank', happened_at: new Date(time).toISOString(), allocations: plan.allocations,
  })
  expect(local.transaction).not.toHaveBeenCalled()
  expect(local.changed).toHaveBeenCalledTimes(1)
})
