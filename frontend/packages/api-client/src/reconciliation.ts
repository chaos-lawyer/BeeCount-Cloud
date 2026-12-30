import { authedGet, authedPost, authedPostForm, authedPut } from './http'

export type StatementMailbox = { enabled: false } | {
  enabled: true
  state: 'waiting' | 'checking' | 'ok' | 'auth_error' | 'error'
  last_checked_at: string | null
  skipped: number
  added: number
}

export type StatementSummary = {
  id: string
  source?: 'imap' | 'upload'
  has_checkpoint?: boolean
  bank: string
  bank_code: string
  format?: 'table' | 'bank'
  period_start: string
  period_end: string
  currency: string
  opening_minor: number | null
  closing_minor: number | null
  computed_minor: number | null
  income_minor?: number
  expense_minor?: number
  verified: boolean
  status: 'unbound' | 'pending' | 'complete' | 'conflict' | 'invalid'
  total: number
  processed: number
  version: number
  ledger_id: string | null
  bindings: Record<string, string>
  uploaded_at: string
}

export type StatementTx = {
  id: string
  revision: number
  type: string
  date: string
  time?: string
  amount_minor: number
  note: string | null
  account_id: string | null
  account_name: string | null
  from_account_name?: string | null
  from_account_id?: string | null
  category_name: string | null
  category_id: string | null
  editable: boolean
  reason: string
}

export type ReconciliationField = 'amount' | 'date' | 'account' | 'category'
export type StatementAction = 'link' | 'create' | 'update' | 'ignore'
export type StatementDraft = {
  action?: StatementAction | null
  /** null uses the import suggestion. An empty string explicitly clears the note. */
  draft_note?: string | null
  write_note?: boolean
  tx_id?: string | null
  revision?: number | null
  fields?: ReconciliationField[]
  date?: string | null
  category_id?: string | null
  from_account_id?: string | null
  original_id?: string | null
  reason?: string | null
}

export type StatementDrafts = Record<string, StatementDraft | null>
export type StatementLine = {
  id: string
  date: string | null
  time?: string | null
  posted: string
  last4: string | null
  binding_key?: string | null
  duplicate_order?: boolean
  description: string
  note: string
  /** Positive is an expense. Income, refunds and repayments are negative. */
  amount_minor: number
  kind: 'expense' | 'income' | 'refund' | 'repayment' | 'installment' | 'interest' | 'adjustment' | 'reference' | 'unknown'
  included: boolean
  match: 'unbound' | 'exact' | 'different' | 'multiple' | 'missing' | 'reference' | 'special'
  candidates: StatementTx[]
  draft: StatementDraft | null
  result: StatementDraft | null
  current_tx: StatementTx | null
  stale: boolean
}

export type FollowupState = 'pending' | 'cross_period' | 'wrong_card' | 'resolved'
export type ClosingPatch =
  | { action: 'mark'; tx_id: string; state: FollowupState }
  | { action: 'balance'; bank_minor: number | null }
  | { action: 'close' | 'reopen' }

export type ClosingReview = {
  stamp: string
  basis: 'debt' | 'balance'
  bank_minor: number | null
  ledger_minor: number
  difference_minor: number | null
  pending: number
  stale_lines: number
  followups: { id: string; revision: number; carried: boolean; state: FollowupState }[]
  snapshot: { stamp: string; bank_minor: number; ledger_minor: number; closed_at: string } | null
  stale: boolean
  can_close: boolean
}

export type StatementDetail = StatementSummary & {
  closing?: ClosingReview | null
  last_change_id?: number
  filtered_total?: number
  lines: StatementLine[]
  accounts: {
    id: string
    name: string
    currency: string
    account_type: string
    bank_name: string | null
    card_last_four: string | null
  }[]
  categories: { id: string; name: string; kind: string }[]
  ledgers: { id: string; name: string }[]
  ledger_only: StatementTx[]
}

export type StatementPreview = {
  preview_id: string
  items: {
    line_id: string
    action: StatementAction
    before: StatementTx | null
    after: StatementTx | null
  }[]
  impacts: Record<string, number>
}

const base = '/reconciliation/statements'
const path = (id: string) => `${base}/${encodeURIComponent(id)}`
const timeout = () => AbortSignal.timeout(30_000)

type Page = { offset?: number; limit?: number }
export type StatementListQuery = Page & {
  period_from?: string
  period_to?: string
  /** ISO timestamps including the UTC offset. */
  imported_from?: string
  imported_to?: string
}
export type StatementLineQuery = Page & {
  date_from?: string
  date_to?: string
  /** HH:MM:SS in Beijing time on the corresponding boundary day (transactions only). */
  time_from?: string
  time_to?: string
  date_field?: 'transaction' | 'posted'
  order?: 'asc' | 'desc'
}

function query(options?: StatementListQuery | StatementLineQuery) {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(options ?? {})) {
    if (value !== undefined) params.set(key, String(value))
  }
  return params.size ? `?${params}` : ''
}

export const reconciliation = {
  mailbox: (token: string) => authedGet<StatementMailbox>('/reconciliation/mailbox', token, timeout()),
  checkMailbox: (token: string) =>
    authedPost<StatementMailbox>('/reconciliation/mailbox/check', token, {}, undefined, AbortSignal.timeout(120_000)),
  list: (token: string, options?: StatementListQuery) =>
    authedGet<StatementSummary[]>(base + query(options), token, timeout()),
  detail: (token: string, id: string, options?: StatementLineQuery) =>
    authedGet<StatementDetail>(path(id) + query(options), token, timeout()),
  upload(token: string, file: File, password?: string) {
    const body = new FormData()
    body.append('file', file)
    if (password) body.append('password', password)
    return authedPostForm<StatementSummary & { duplicate: boolean }>('/reconciliation/uploads', token, body, timeout())
  },
  bind: (token: string, id: string, version: number, ledger_id: string, bindings: Record<string, string>) =>
    authedPut<StatementDetail>(path(id) + '/bindings', token, { version, ledger_id, bindings }, timeout()),
  closing: (token: string, id: string, version: number, stamp: string, patch: ClosingPatch) =>
    authedPut<StatementDetail>(path(id) + '/closing', token, { version, stamp, ...patch }, timeout()),
  drafts: (token: string, id: string, version: number, drafts: StatementDrafts) =>
    authedPut<{ version: number }>(path(id) + '/draft', token, { version, drafts }, timeout()),
  search(token: string, id: string, q: string, original = false) {
    return authedPost<StatementTx[]>(path(id) + '/transactions/search', token, { q, original }, undefined, timeout())
  },
  preview: (token: string, id: string, version: number, line_ids: string[]) =>
    authedPost<StatementPreview>(path(id) + '/preview', token, { version, line_ids }, undefined, timeout()),
  commit: (token: string, id: string, version: number, line_ids: string[], preview_id: string, key: string) =>
    authedPost<{ version: number; processed: number; change_id: number | null }>(
      path(id) + '/commit', token, { version, line_ids, preview_id }, key, timeout(),
    ),
  reopen: (token: string, id: string, version: number, line_ids: string[]) =>
    authedPost<StatementDetail>(path(id) + '/reopen', token, { version, line_ids }, undefined, timeout()),
}

export type CreditAllocation = {
  account_id: string
  statement_date: string
  rule: 'current_cycle' | 'next_cycle'
  ledger_id: string
  tx_id: string
  revision: number
  amount_minor: number | null
  version: number
}

const creditPath = '/reconciliation/credit-allocations'
export function fetchCreditAllocations(token: string, since: string) {
  return authedGet<CreditAllocation[]>(creditPath + '?since=' + encodeURIComponent(since), token, timeout())
}
export function saveCreditAllocation(token: string, entry: CreditAllocation & { offset_minutes: number }) {
  return authedPut<CreditAllocation>(creditPath, token, entry, timeout())
}

export type CreditStatementDecision = {
  account_id: string
  statement_date: string
  rule: CreditAllocation['rule']
  amount_minor: number | null
  confirmed_paid: boolean
  version: number
  candidate: { statement_id: string; bank: string; amount_minor: number } | null
}

const creditStatementsPath = '/reconciliation/credit-statements'
export function fetchCreditStatements(token: string, since: string) {
  return authedGet<CreditStatementDecision[]>(creditStatementsPath + '?since=' + encodeURIComponent(since), token, timeout())
}
export function saveCreditStatement(
  token: string, entry: Omit<CreditStatementDecision, 'candidate'> & { bank_statement_id?: string },
) {
  return authedPut<CreditStatementDecision>(creditStatementsPath, token, entry, timeout())
}
