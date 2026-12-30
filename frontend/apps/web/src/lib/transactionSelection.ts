import { isRepayment } from '@beecount/web-features'
import type { ReadTransaction } from '@beecount/api-client'

export const selectionLimit = 200

/** Rows are immutable snapshots. A page refresh must never silently change what was confirmed. */
export function selectionSnapshot(rows: ReadonlyMap<string, ReadTransaction>, visible: ReadTransaction[]) {
  const items = [...rows.values()]
  const visibleIds = new Set(visible.map(row => row.id))
  const hidden = items.filter(row => !visibleIds.has(row.id)).length
  const revisions = items.map(row => row.revision)
  const valid = items.length > 0 && items.length <= selectionLimit &&
    revisions.every(id => Number.isSafeInteger(id)) &&
    !items.some(row => row.reimbursement_group?.length) &&
    !visible.some(row => rows.has(row.id) && rows.get(row.id)?.revision !== row.revision)
  return {
    items, hidden, valid,
    // last_change_id is a ledger cursor. revision is a distinct per-row guard.
    baseChangeId: Math.max(0, ...items.map(row => row.last_change_id ?? 0),
      ...visible.filter(row => rows.has(row.id)).map(row => row.last_change_id ?? 0)),
    ids: items.map(row => row.id),
    revisions: revisions as number[],
  }
}

export function selectionKind(row: ReadTransaction) {
  if (row.financial_details?.settlement_kind === 'refund') return 'settlementView.refund'
  if (row.financial_details?.settlement_kind === 'reimbursement_receipt') return 'settlementView.receipt'
  return isRepayment(row) ? 'recording.repayment' : `enum.txType.${row.tx_type}` as const
}

/** Deletion affects original entries. Never add principal or mixed currencies to spending. */
export function selectionTotals(items: ReadTransaction[], base: string) {
  type Kind = ReturnType<typeof selectionKind> | 'recording.fee'
  const totals = new Map<string, { kind: Kind; currency: string; minor: number }>()
  const add = (kind: Kind, currency: string, minor: number) => {
    const key = kind + ':' + currency
    totals.set(key, { kind, currency, minor: (totals.get(key)?.minor ?? 0) + minor })
  }
  for (const row of items) {
    const currency = row.currency_code || base
    add(selectionKind(row), currency, Math.round(row.amount * 100))
    if (row.financial_details?.fee_minor) add('recording.fee', currency, row.financial_details.fee_minor)
  }
  return [...totals.values()]
}

type Filters = {
  review?: string
  txType: '' | ReadTransaction['tx_type']
  accountSyncId: string
  categorySyncId: string
  directOnly: boolean
  tagSyncId: string
  amountMin: string
  amountMax: string
  dateFrom: string
  dateTo: string
}

export function transactionQuery(filter: Filters, query: string, userId?: string) {
  const until = filter.dateTo ? new Date(filter.dateTo + 'T00:00:00') : undefined
  if (until) until.setDate(until.getDate() + 1)
  const amount = (value: string) => value && Number.isFinite(Number(value)) ? Number(value) : undefined
  return {
    userId,
    review: filter.review || undefined,
    q: query || undefined,
    txType: filter.txType || undefined,
    accountSyncId: filter.accountSyncId || undefined,
    categorySyncId: filter.categorySyncId || undefined,
    directOnly: filter.directOnly || undefined,
    tagSyncId: filter.tagSyncId || undefined,
    amountMin: amount(filter.amountMin),
    amountMax: amount(filter.amountMax),
    dateFrom: filter.dateFrom ? new Date(filter.dateFrom + 'T00:00:00').toISOString() : undefined,
    dateTo: until?.toISOString(),
  }
}
