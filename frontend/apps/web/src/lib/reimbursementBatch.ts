import type { ReadTransaction, ReimbursementBatch } from '@beecount/api-client'
import { outstandingMinor } from '@beecount/web-features'

export { outstandingMinor }
export const maxBatchSize = 500

export function makeAllocations(rows: ReadTransaction[], amounts: Map<string, string>) {
  const allocations: ReimbursementBatch['allocations'] = []
  let total = 0
  for (const row of rows) {
    const text = amounts.get(row.id)
    if (text === undefined) continue
    if (row.revision == null || (text !== '' && !/^\d+(\.\d{1,2})?$/.test(text))) return null
    const remaining = outstandingMinor(row)
    // An empty input uses the selected snapshot's balance, without a decimal round trip.
    const amount = text === '' ? remaining : Math.round(Number(text) * 100)
    if (!Number.isSafeInteger(amount) || amount <= 0 || !remaining) return null
    total += amount
    allocations.push({
      original_transaction_id: row.id, expected_revision: row.revision,
      remaining_minor: remaining, amount_minor: amount,
    })
  }
  if (allocations.length !== amounts.size || !Number.isSafeInteger(total) || amounts.size > maxBatchSize) return null
  return { allocations, total }
}
