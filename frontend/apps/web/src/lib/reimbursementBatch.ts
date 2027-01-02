import type { ReadAccount, ReadTransaction, ReimbursementBatch, ReimbursementReceipt, ReimbursementUpdate } from '@beecount/api-client'
import { isoToDatetimeLocal, outstandingMinor, settlementOriginal } from '@beecount/web-features'
import type { Operation } from '../local/db'

export { outstandingMinor }
export const maxBatchSize = 500

function parseMinor(text: string) {
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null
  const amount = Math.round(Number(text) * 100)
  return Number.isSafeInteger(amount) && amount > 0 ? amount : null
}

export function makeAllocations(rows: ReadTransaction[], amounts: Map<string, string>) {
  const allocations: ReimbursementBatch['allocations'] = []
  let total = 0
  for (const row of rows) {
    const text = amounts.get(row.id)
    if (text === undefined) continue
    if (row.revision == null) return null
    const remaining = outstandingMinor(row)
    // An empty input uses the selected snapshot's balance, without a decimal round trip.
    const amount = text === '' ? remaining : parseMinor(text)
    if (!amount || !Number.isSafeInteger(amount) || !remaining) return null
    total += amount
    allocations.push({
      original_transaction_id: row.id, expected_revision: row.revision,
      remaining_minor: remaining, amount_minor: amount,
    })
  }
  if (allocations.length !== amounts.size || !Number.isSafeInteger(total) || amounts.size > maxBatchSize) return null
  return { allocations, total }
}

/** 修改以到账单为准。原支出只用于展示，不能把原单的 ID 或修订号用于更新到账。 */
export function prepareReimbursementEdit(rows: ReimbursementReceipt[], book: string, receiptId: string, base: string) {
  if (rows.length < 2 || rows.length > maxBatchSize || !rows.some(row => row.id === receiptId)) return null
  const first = rows[0]
  const currency = (first.currency_code || base).toUpperCase()
  const batchId = first.financial_details?.reimbursement_batch_id ?? null
  const amounts = new Map<string, string>()
  const remaining = new Map<string, number>()
  const originals = new Set<string>()
  const firstTime = isoToDatetimeLocal(first.happened_at)
  for (const row of rows) {
    const original = settlementOriginal(row)
    if (row.ledger_id !== book || !row.id || row.id.startsWith('local:') || amounts.has(row.id) ||
        row.tx_type !== 'income' || row.financial_details?.settlement_kind !== 'reimbursement_receipt' ||
        (row.financial_details.reimbursement_batch_id ?? null) !== batchId ||
        (row.currency_code || base).toUpperCase() !== currency || !original || originals.has(original.id) ||
        row.revision == null || !Number.isSafeInteger(row.remaining_minor) || row.remaining_minor < 0 ||
        !isoToDatetimeLocal(row.happened_at)) return null
    if (!batchId && (!row.account_id || row.account_id !== first.account_id ||
        Math.floor(Date.parse(row.happened_at) / 1000) !== Math.floor(Date.parse(first.happened_at) / 1000))) return null
    amounts.set(row.id, row.amount.toFixed(2))
    remaining.set(row.id, row.remaining_minor)
    originals.add(original.id)
  }
  const accountId = rows.every(row => row.account_id === first.account_id) ? first.account_id || '' : ''
  const time = rows.every(row => isoToDatetimeLocal(row.happened_at) === firstTime) ? firstTime : ''
  const firstNote = (first.note || '').trim()
  const note = rows.every(row => (row.note || '').trim() === firstNote) ? firstNote : ''
  return { rows, book, currency, batchId, amounts, remaining, originals, accountId, time, note }
}

export type ReimbursementEdit = NonNullable<ReturnType<typeof prepareReimbursementEdit>>

export function hasPendingReimbursement(batch: ReimbursementEdit, operations: Operation[]) {
  return operations.some(op => op.ledgerId === batch.book && (
    batch.amounts.has(op.target) || batch.originals.has(op.target) ||
    batch.originals.has(op.body.financial_details?.original_transaction_id || '') ||
    batch.originals.has(op.original?.financial_details?.original_transaction_id || '')
  ))
}

export function makeReimbursementUpdate(
  batch: ReimbursementEdit,
  amounts: Map<string, string>,
  account: ReadAccount | undefined,
  time: string,
  note?: string,
  noteTouched = false,
) {
  if (amounts.size !== batch.rows.length) return null
  const allocations: ReimbursementUpdate['allocations'] = []
  let total = 0
  let changed = false
  for (const row of batch.rows) {
    const amount = parseMinor(amounts.get(row.id) ?? '')
    if (amount == null) return null
    total += amount
    if (amount !== Math.round(row.amount * 100)) changed = true
    allocations.push({
      receipt_id: row.id, original_transaction_id: row.financial_details!.original_transaction_id!,
      expected_revision: row.revision!, remaining_minor: row.remaining_minor, amount_minor: amount,
    })
  }
  if (!Number.isSafeInteger(total)) return null
  const newAccount = account?.id !== batch.accountId ? account : undefined
  // datetime-local 会省略 :00。未改时间应保留服务端每笔原始秒数和毫秒。
  const localTime = time.length === 16 ? time + ':00' : time
  const at = localTime && localTime !== batch.time ? new Date(localTime) : null
  if (at && !Number.isFinite(at.getTime())) return null
  const cleanNote = (note ?? '').trim()
  const noteChanged = noteTouched && cleanNote !== batch.note
  const payload: ReimbursementUpdate = {
    base_change_id: batch.rows[0].last_change_id, reimbursement_batch_id: batch.batchId, currency: batch.currency,
    account_id: newAccount?.id ?? null, account_name: newAccount?.name ?? null,
    happened_at: at?.toISOString() ?? null,
    ...(noteChanged ? { note: cleanNote || null } : {}),
    allocations,
  }
  return { total, allocations, payload, changed: changed || !!newAccount || !!at || noteChanged }
}
