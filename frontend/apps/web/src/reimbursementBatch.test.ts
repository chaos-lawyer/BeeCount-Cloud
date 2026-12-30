import { afterEach, expect, it, vi } from 'vitest'
import { fetchWorkspaceTransactions, reimburseTransactions, type ReadTransaction } from '@beecount/api-client'
import { makeAllocations, maxBatchSize, outstandingMinor } from './lib/reimbursementBatch'

const expense = {
  id: 'fare', amount: 10.11, revision: 5,
  settlement_totals: { reimbursement_minor: 401, refund_minor: 200 }
} as ReadTransaction
const rows = [expense, { ...expense, id: 'tea', revision: 14, amount: 9.12 }]

afterEach(() => vi.unstubAllGlobals())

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
