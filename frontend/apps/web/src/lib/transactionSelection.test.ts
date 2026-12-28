import { describe, expect, it } from 'vitest'
import type { ReadTransaction } from '@beecount/api-client'
import { selectionSnapshot, selectionTotals, transactionQuery } from './transactionSelection'

const row = (id: string, amount: number, extra: Partial<ReadTransaction> = {}) =>
  ({ id, amount, tx_type: 'expense', revision: 8, ...extra } as ReadTransaction)

describe('transaction selection', () => {
  const taxi = row('taxi', 35.8)
  const lunch = row('lunch', 32)
  const selected = new Map([taxi, lunch].map(r => [r.id, r]))
  it('retains the exact deletion and export list when a query hides a row', () => {
    const snapshot = selectionSnapshot(selected, [lunch])
    expect(snapshot).toMatchObject({ ids: ['taxi', 'lunch'], hidden: 1, revisions: [8, 8], valid: true })
    expect(selectionTotals(snapshot.items, 'CNY')).toEqual([
      { kind: 'enum.txType.expense', currency: 'CNY', minor: 6780 },
    ])
  })
  it('uses the newest observed ledger cursor without replacing selected row versions', () => {
    const observed = [{...taxi, last_change_id:42}, {...lunch, last_change_id:40}, row('outside', 20, {last_change_id:70})]
    expect(selectionSnapshot(selected, observed)).toMatchObject({baseChangeId:42, revisions:[8,8]})
  })
  it('rejects changed revisions, unversioned rows and grouped display rows', () => {
    expect(selectionSnapshot(selected, [{ ...taxi, revision: 9 }]).valid).toBe(false)
    for (const item of [{ ...taxi, revision: undefined }, { ...taxi, reimbursement_group: [lunch] }]) {
      expect(selectionSnapshot(new Map([['taxi', item as ReadTransaction]]), []).valid).toBe(false)
    }
  })
  it('separates transfers, fees, refunds and currencies', () => {
    const items = [
      lunch, row('storage', 10, { currency_code: 'USD', native_amount: 72 }),
      row('transfer', 100, { tx_type: 'transfer', financial_details: { fee_minor: 200 } as ReadTransaction['financial_details'] }),
      row('refund', 30, { tx_type: 'income', financial_details: { settlement_kind: 'refund' } as ReadTransaction['financial_details'] }),
    ]
    expect(selectionTotals(items, 'CNY').map(x => [x.kind, x.currency, x.minor])).toEqual([
      ['enum.txType.expense', 'CNY', 3200], ['enum.txType.expense', 'USD', 1000],
      ['enum.txType.transfer', 'CNY', 10000], ['recording.fee', 'CNY', 200], ['settlementView.refund', 'CNY', 3000],
    ])
  })
  it('uses the live query, exact account ID and local exclusive date boundary for list and CSV', () => {
    const filter = { q: 'old', txType: '' as const, accountSyncId: 'cash', dateFrom: '2026-12-01',
      dateTo: '2026-12-31', categorySyncId: '', tagSyncId: '', directOnly: false, amountMin: '0', amountMax: '' }
    const query = transactionQuery(filter, '', 'u')
    expect(query).toMatchObject({ q: undefined, userId: 'u', accountSyncId: 'cash', amountMin: 0,
      dateFrom: new Date(2026, 11, 1).toISOString(), dateTo: new Date(2027, 0, 1).toISOString() })
    expect(query).not.toHaveProperty('accountName')
  })
})
