import { afterEach, expect, it, vi } from 'vitest'

import { deleteAccount, previewAccountDeletion, type AccountDeletionPreview } from '@beecount/api-client'
import { canMoveTo, destinationLabels, fillUndecided, reviewDecisions } from './lib/accountDeletion'

const cash = { id: 'cash', name: 'Cash', revision: 99 }
const bank = { id: 'bank', name: 'Bank', revision: 7 }
const expense = {
  ledger_id: 'book', ledger_name: 'Book', tx_id: 'same', revision: 5, tx_type: 'expense',
  category: 'Food', note: null, other_account_id: null, other_account_name: null,
  happened_at: '2026-01-02T12:00:00Z', currency: 'CNY', amount: 100, side: 'account' as const, can_move: true
}
const preview: AccountDeletionPreview = {
  account_id: 'old', name: 'Old', currency: 'CNY', revision: 3, targets: [cash, bank],
  transactions: [
    expense,
    { ...expense, ledger_id: 'work', revision: 12, tx_type: 'transfer', side: 'from', other_account_id: cash.id },
    { ...expense, tx_id: 'third' }
  ]
}

afterEach(() => vi.unstubAllGlobals())

it('starts undecided, skips self-transfers and never overrides earlier choices', () => {
  expect(reviewDecisions(preview, {})).toMatchObject({ decisions: [], pending: 3, deleted: 0 })
  const first = fillUndecided(preview, { 2: 'delete' }, cash)
  expect(first).toEqual({ 0: cash, 2: 'delete' })
  expect(reviewDecisions(preview, { ...first, 1: cash }).pending).toBe(1)
  const next = fillUndecided(preview, first, bank)
  expect(reviewDecisions(preview, next)).toEqual({ pending: 0, deleted: 1, moved: 2, decisions: [
    { tx_id: 'same', ledger_id: 'book', expected_revision: 5, action: 'move', target_account_id: 'cash', target_revision: 99 },
    { tx_id: 'same', ledger_id: 'work', expected_revision: 12, action: 'move', target_account_id: 'bank', target_revision: 7 },
    { tx_id: 'third', ledger_id: 'book', expected_revision: 5, action: 'delete' }
  ] })
})

it('excludes the other transfer endpoint even for old name-only records', () => {
  expect(canMoveTo({ ...expense, side: 'to', other_account_name: 'Cash' }, cash)).toBe(false)
  expect(canMoveTo({ ...expense, side: 'both' }, bank)).toBe(false)
  expect(canMoveTo({ ...expense, side: 'from', other_account_id: 'another', other_account_name: 'Cash' }, cash)).toBe(true)
})

it('submits the complete plan as a single versioned delete request', async () => {
  const http = vi.fn().mockImplementation(() => Promise.resolve(Response.json(preview)))
  vi.stubGlobal('fetch', http)
  await previewAccountDeletion('token', 'book / a', 'wallet?')
  expect(http.mock.calls[0][0]).toContain('book%20%2F%20a/accounts/wallet%3F/deletion-preview')
  const plan = { expected_revision: 3, decisions: reviewDecisions(preview, { 0: bank, 1: bank, 2: 'delete' }).decisions }
  await deleteAccount('token', 'book / a', 'wallet?', 33, plan)
  expect(http).toHaveBeenCalledTimes(2)
  const [url, init] = http.mock.calls[1]
  expect(url).toContain('book%20%2F%20a/accounts/wallet%3F')
  expect(init.method).toBe('DELETE')
  expect(JSON.parse(init.body)).toEqual({ base_change_id: 33, ...plan })
})

it('distinguishes same-named targets and keeps other names short', () => {
  const labels = destinationLabels([cash, bank, { ...cash, id: 'wallet' }])
  expect(labels.get('cash')).toBe('Cash · cash')
  expect(labels.get('wallet')).toBe('Cash · wallet')
  expect(labels.get('bank')).toBe('Bank')
  expect(canMoveTo({ ...expense, can_move: false }, bank)).toBe(false)
})
