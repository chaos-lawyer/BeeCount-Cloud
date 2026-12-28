import { afterEach, expect, it, vi } from 'vitest'
import { fetchWorkspaceTransactions, reimburseTransactions, type ReadTransaction } from '@beecount/api-client'
import { makeAllocations, outstandingMinor } from './lib/reimbursementBatch'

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

it('rejects stale selection, invalid precision, non-positive and unsafe amounts', () => {
  for (const amount of ['-1', '0', '1e3', '1.234', '', '9007199254740993']) {
    expect(makeAllocations(rows, new Map([['fare', amount]]))).toBeNull()
  }
  expect(makeAllocations(rows, new Map([['missing', '1.01']]))).toBeNull()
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
