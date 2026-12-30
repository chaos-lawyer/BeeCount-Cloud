import { decimal } from './reimbursementXlsx'
import { fetchReadTransactions, type ReadTransaction } from '@beecount/api-client'
import { isoToDatetimeLocal, outstandingMinor } from '@beecount/web-features'

export type ClaimView = 'pending' | 'closed'
type Entry = {
  id: string
  date: string
  project: string
  reason: string
  invoice: string
  amountMinor: number
}
export type ClaimLine = Entry & { parts?: Entry[] }

export function claimView(row: ReadTransaction): ClaimView | null {
  if (row.tx_type !== 'expense' || !row.financial_details?.reimbursable || row.reimbursement_group?.length) return null
  return row.financial_details.reimbursement_closed || !outstandingMinor(row) ? 'closed' : 'pending'
}

export function claimMinor(row: ReadTransaction, view: ClaimView) {
  return view === 'pending' ? outstandingMinor(row) : row.settlement_totals?.reimbursement_minor ?? 0
}

export const claimDate = (row: ReadTransaction) => isoToDatetimeLocal(row.happened_at).slice(0, 10)
export const claimCurrency = (row: ReadTransaction, base: string) => (row.currency_code || base).toUpperCase()

// Use the same ledger read as the transaction list, including the local replica's pending changes.
// A moving page boundary must never silently drop a row or count it twice.
export async function loadClaims(token: string, book: string, view: ClaimView, signal: AbortSignal) {
  const limit = 1000
  const all = new Map<string, ReadTransaction>()
  for (let offset = 0; ; offset += limit) {
    const page = await fetchReadTransactions(token, book, { reimbursement: view, offset, limit, signal })
    signal.throwIfAborted()
    for (const row of page) {
      if (row.ledger_id !== book || all.has(row.id) || claimView(row) !== view) throw new ChangedClaims()
      all.set(row.id, row)
    }
    if (page.length < limit) return all
  }
}

export class ChangedClaims extends Error {}

// A receipt may change the remaining balance without changing the original's revision.
export function claimsMatch(rows: ReadTransaction[], current: ReadonlyMap<string, ReadTransaction>) {
  return rows.every(row => {
    const now = current.get(row.id)
    return now && now.ledger_id === row.ledger_id && now.revision === row.revision &&
      now.amount === row.amount && now.currency_code === row.currency_code &&
      now.happened_at === row.happened_at && now.note === row.note &&
      (row.note?.trim() || now.category_name === row.category_name) && claimView(now) === claimView(row) &&
      (now.settlement_totals?.refund_minor ?? 0) === (row.settlement_totals?.refund_minor ?? 0) &&
      (now.settlement_totals?.reimbursement_minor ?? 0) === (row.settlement_totals?.reimbursement_minor ?? 0)
  })
}

function chronological(lines: ClaimLine[]) {
  return lines.sort((a, b) => a.date.localeCompare(b.date))
}

export function makeSheet(rows: ReadTransaction[], view: ClaimView, previous: ClaimLine[] = []) {
  const remaining = new Map(rows.map(row => [row.id, row]))
  const result: ClaimLine[] = []
  // Returning to the picker keeps edits. Removing part of a group restores the remaining originals.
  for (const line of previous) {
    const parts = line.parts ?? [line]
    if (parts.every(part => remaining.has(part.id))) {
      result.push(line)
      for (const part of parts) remaining.delete(part.id)
    } else {
      for (const part of parts) if (remaining.delete(part.id)) result.push(part)
    }
  }
  for (const row of [...remaining.values()].sort((a, b) => Date.parse(a.happened_at) - Date.parse(b.happened_at))) {
    result.push({
      id: row.id, date: claimDate(row), amountMinor: claimMinor(row, view),
      project: '', reason: row.note?.trim() || row.category_name || '', invoice: '',
    })
  }
  return chronological(result)
}

function combine(lines: ClaimLine[], field: 'project' | 'reason' | 'invoice') {
  const values: string[] = lines.flatMap(line => {
    const parts = line.parts?.map(part => part[field].trim()).filter(Boolean)
    return parts && line[field] === [...new Set(parts)].join('、') ? parts : [line[field].trim()]
  })
  return [...new Set(values.filter(Boolean))].join('、')
}

export function mergeClaims(lines: ClaimLine[], selection: ReadonlySet<string>) {
  const group = chronological(lines.filter(line => selection.has(line.id)))
  if (group.length < 2) return lines
  const merged: ClaimLine = {
    id: group[0].id, date: group[0].date,
    amountMinor: group.reduce((sum, line) => sum + line.amountMinor, 0),
    project: combine(group, 'project'), reason: combine(group, 'reason'), invoice: combine(group, 'invoice'),
    parts: group.flatMap(line => line.parts ?? [line]),
  }
  return chronological(lines.flatMap(line => !selection.has(line.id) ? [line] : line === group[0] ? [merged] : []))
}

export function editedGroup(line: ClaimLine) {
  if (!line.parts) return false
  const parts = line.parts
  return line.date !== parts[0].date ||
    (['project', 'reason', 'invoice'] as const).some(field => line[field] !== combine(parts, field))
}

export function splitClaim(lines: ClaimLine[], id: string) {
  return chronological(lines.flatMap(line => line.id === id && line.parts ? line.parts : [line]))
}

// Check the exact original IDs and amounts, not just the grand total, before releasing any data.
export function validateSheet(lines: ClaimLine[], rows: ReadTransaction[], view: ClaimView, base: string) {
  const remaining = new Map(rows.map(row => [row.id, row]))
  if (!rows.length || rows.length !== remaining.size) return false
  const currency = claimCurrency(rows[0], base)
  let total = 0
  for (const line of lines) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(line.date) || line.date < '1900-01-01' ||
      !Number.isFinite(Date.parse(line.date)) || new Date(line.date).toISOString().slice(0, 10) !== line.date ||
      [line.project, line.reason, line.invoice].some(text => text.length > 32767)) return false
    let sum = 0
    for (const part of line.parts ?? [line]) {
      const row = remaining.get(part.id)
      if (!row || row.ledger_id !== rows[0].ledger_id || claimCurrency(row, base) !== currency ||
        claimView(row) !== view || !Number.isSafeInteger(part.amountMinor) || part.amountMinor <= 0 ||
        part.amountMinor !== claimMinor(row, view)) return false
      sum += part.amountMinor
      remaining.delete(part.id)
    }
    if (sum !== line.amountMinor || sum <= 0) return false
    total += sum
  }
  return !remaining.size && Number.isSafeInteger(total)
}

// Pasting into an existing monthly table should neither inject a formula nor shift columns.
function pasteText(value: string) {
  const flat = value.replace(/[\u0000-\u001f\u007f]+/g, ' ')
  return /^\s*[=+@-]/.test(flat) ? "'" + flat : flat
}

export function sheetClipboard(lines: ClaimLine[]) {
  return lines.map(({ date, amountMinor, project, reason, invoice }) => [
    date, decimal(amountMinor), ...[project, reason, invoice].map(pasteText),
  ].join('\t')).join('\n')
}
