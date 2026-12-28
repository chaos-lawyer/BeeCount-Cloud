import {
  ApiError,
  type StatementDetail, type StatementDraft, type StatementDrafts, type StatementLine, type StatementTx,
} from '@beecount/api-client'

export type Tab = 'pending' | 'attention' | 'exact' | 'reference' | 'processed'
export const tabs: Tab[] = ['pending', 'attention', 'exact', 'reference', 'processed']

export function onTab(line: StatementLine, tab: Tab) {
  if (!line.included) return tab === 'reference'
  if (line.result) return tab === 'processed'
  return tab === 'pending' || (line.match === 'exact' ? tab === 'exact' : tab === 'attention')
}

export function noteOf(line: StatementLine) {
  return (line.result ?? line.draft)?.draft_note ?? line.note
}

export function onlyNote(line: StatementLine): StatementDraft | null {
  const note = noteOf(line).trim()
  return note === line.note ? null : { draft_note: note }
}

export function canCreate(line: StatementLine) {
  return line.included && !line.result &&
    (line.kind === 'repayment' || line.kind === 'refund' || line.kind === 'interest' || line.kind === 'expense')
}

export function selectedIds(lines: StatementLine[]) {
  return lines.filter(line => line.included && !line.result && line.draft?.action).map(line => line.id)
}

/** Only reviewed rows contribute. Never present unmatched ledger entries or an
 * unprocessed statement as a fully reconciled account. */
export function reviewDifferences(lines: StatementLine[]) {
  let count = 0
  let amount = 0
  for (const line of lines) {
    if (!line.included || !line.result || line.stale) continue
    const tx = line.current_tx
    if (!tx && line.result.action !== 'ignore') continue
    const difference = line.amount_minor - Math.sign(line.amount_minor) * (tx?.amount_minor ?? 0)
    if (difference !== 0) {
      count++
      amount += difference
    }
  }
  return { count, amount }
}

export function claimedByOther(lines: StatementLine[], line: StatementLine, id: string) {
  return lines.some(l => l.id !== line.id && (l.result ?? l.draft)?.tx_id === id)
}

export function bulkEligible(lines: StatementLine[], visible: StatementLine[]) {
  const used = new Set<string>()
  const repeated = new Set<string>()
  for (const line of lines) {
    const id = (line.result ?? line.draft)?.tx_id
    if (id) repeated.add(id)
    if (!line.included || line.result || line.draft?.action) continue
    for (const tx of line.candidates) {
      if (used.has(tx.id)) repeated.add(tx.id)
      used.add(tx.id)
    }
  }
  return visible.filter(line => line.included && !line.result && !line.draft?.action &&
    line.match === 'exact' && line.candidates.length === 1 && !repeated.has(line.candidates[0].id))
}

export function linkDraft(line: StatementLine, tx: StatementTx): StatementDraft {
  return { ...onlyNote(line), action: 'link', tx_id: tx.id, revision: tx.revision }
}

export function withDrafts(detail: StatementDetail, changes: StatementDrafts): StatementDetail {
  return {
    ...detail,
    lines: detail.lines.map(line => Object.prototype.hasOwnProperty.call(changes, line.id)
      ? { ...line, draft: changes[line.id] } : line),
  }
}

export function minor(value: number, currency = 'CNY', signed = false) {
  const sign = value < 0 ? '−' : value && signed ? '+' : ''
  return sign + (currency === 'CNY' ? '¥' : currency + ' ') +
    (Math.abs(value) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

export function newRequestKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  return Array.from(bytes, v => v.toString(16).padStart(2, '0')).join('')
}

export function errorKey(err: unknown) {
  if (!(err instanceof ApiError)) return 'recon.error.network'
  const code = err.message.replace(/^\[[^\]]*\]\s*/, '')
  if (err.status === 409) {
    if (['TRANSACTION_CHANGED', 'ALREADY_LINKED', 'POSSIBLE_DUPLICATE'].includes(code)) return 'recon.error.' + code
    return 'recon.error.conflict'
  }
  if (err.status === 404 || err.status === 403) return 'recon.error.unavailable'
  if (err.status === 413) return 'recon.error.size'
  if (err.status === 422 || err.status === 400) {
    if (['INVALID_ACCOUNT', 'INVALID_CATEGORY', 'INVALID_ORIGINAL', 'INVALID_BINDINGS', 'INVALID_DATE',
      'UNVERIFIED', 'INVALID_STATEMENT', 'INVALID_ACTION'].includes(code)) return 'recon.error.' + code
    return 'recon.error.invalid'
  }
  return 'recon.error.network'
}

/**
 * Every save replaces complete rows, guarded by one statement version. Buffer
 * edits made during an in-flight save and serialize them against its response.
 * On conflict retain the unsaved rows for explicit recovery, never rebase a write.
 */
export class DraftWriter {
  private pending: StatementDrafts = {}
  private noteEdits = new Set<string>()
  private running: Promise<void> | null = null
  private failure: unknown
  constructor(
    public version: number,
    private save: (version: number, changes: StatementDrafts) => Promise<{ version: number }>,
  ) {}

  put(changes: StatementDrafts, editedNotes: string[] = []) {
    Object.assign(this.pending, changes)
    for (const id of editedNotes) this.noteEdits.add(id)
  }

  reset(version: number) {
    this.pending = {}
    this.noteEdits.clear()
    this.failure = undefined
    this.version = version
  }

  get dirty() {
    return !!this.running || Object.keys(this.pending).length > 0
  }

  flush(): Promise<void> {
    if (this.running) return this.running
    if (this.failure) return Promise.reject(this.failure)
    if (!this.dirty) return Promise.resolve()
    this.running = this.drain().finally(() => { this.running = null })
    return this.running
  }

  private async drain() {
    while (Object.keys(this.pending).length) {
      const changes = this.pending
      const edited = this.noteEdits
      this.noteEdits = new Set()
      this.pending = {}
      try {
        const saved = await this.save(this.version, changes)
        this.version = saved.version
      } catch (error) {
        this.pending = { ...changes, ...this.pending }
        for (const id of edited) this.noteEdits.add(id)
        this.failure = error
        throw error
      }
    }
  }

  // On reload retain edited notes only. Decisions (and tx revisions) must come
  // from the new server copy, especially if another tab already processed a row.
  recoverNotes(fresh: StatementDetail): StatementDrafts {
    const changes: StatementDrafts = {}
    for (const line of fresh.lines) {
      if (!line.included || line.result || !this.noteEdits.has(line.id)) continue
      const draft_note = this.pending[line.id]?.draft_note ?? null
      if (draft_note !== (line.draft?.draft_note ?? null)) {
        changes[line.id] = { ...line.draft, draft_note }
      }
    }
    return changes
  }
}
