import { authedDelete, authedGet, authedPatch, authedPost, localDataFor } from './http'
import type {
  AccountPayload,
  BudgetCreatePayload,
  BudgetUpdatePayload,
  CategoryPayload,
  LedgerCreatePayload,
  LedgerMetaPayload,
  ReadAccount,
  ReadCategory,
  ReadTag,
  TagPayload,
  TxPayload,
  WriteCommitMeta
} from './types'

export async function createLedger(token: string, payload: LedgerCreatePayload): Promise<WriteCommitMeta> {
  return authedPost<WriteCommitMeta>('/write/ledgers', token, payload)
}

export async function updateLedgerMeta(
  token: string,
  ledgerId: string,
  baseChangeId: number,
  payload: LedgerMetaPayload
): Promise<WriteCommitMeta> {
  return authedPatch<WriteCommitMeta>(`/write/ledgers/${encodeURIComponent(ledgerId)}/meta`, token, {
    base_change_id: baseChangeId,
    ...payload
  })
}

/** Soft-delete a ledger. Server writes a tombstone SyncChange; history kept. */
export async function deleteLedger(token: string, ledgerId: string): Promise<WriteCommitMeta> {
  return authedDelete<WriteCommitMeta>(`/write/ledgers/${encodeURIComponent(ledgerId)}`, token)
}

export async function createTransaction(
  token: string,
  ledgerId: string,
  baseChangeId: number,
  payload: TxPayload
): Promise<WriteCommitMeta> {
  const local = localDataFor(token)
  if (local) return local.transaction(ledgerId, null, 'POST', { base_change_id: baseChangeId, ...payload })
  return authedPost<WriteCommitMeta>(`/write/ledgers/${encodeURIComponent(ledgerId)}/transactions`, token, {
    base_change_id: baseChangeId,
    ...payload
  })
}

export async function updateTransaction(
  token: string,
  ledgerId: string,
  txId: string,
  baseChangeId: number,
  payload: Partial<TxPayload> & { expected_revision?: number }
): Promise<WriteCommitMeta> {
  const local = localDataFor(token)
  if (local) return local.transaction(ledgerId, txId, 'PATCH', { base_change_id: baseChangeId, ...payload })
  return authedPatch<WriteCommitMeta>(
    `/write/ledgers/${encodeURIComponent(ledgerId)}/transactions/${encodeURIComponent(txId)}`,
    token,
    {
      base_change_id: baseChangeId,
      ...payload
    }
  )
}

export async function deleteTransaction(
  token: string,
  ledgerId: string,
  txId: string,
  baseChangeId: number,
  expectedRevision?: number
): Promise<WriteCommitMeta> {
  const local = localDataFor(token)
  if (local) return local.transaction(ledgerId, txId, 'DELETE', { base_change_id: baseChangeId, expected_revision: expectedRevision })
  return authedDelete<WriteCommitMeta>(
    `/write/ledgers/${encodeURIComponent(ledgerId)}/transactions/${encodeURIComponent(txId)}`,
    token,
    { base_change_id: baseChangeId, expected_revision: expectedRevision }
  )
}

export type BatchDeleteTxFailure = {
  tx_id: string
  reason: 'not_found' | 'permission_denied' | 'conflict'
  message?: string | null
}

export type BatchDeleteTxResponse = {
  ledger_id: string
  base_change_id: number
  new_change_id: number
  server_timestamp: string
  deleted_tx_ids: string[]
  failed: BatchDeleteTxFailure[]
}

/**
 * POST /write/ledgers/{id}/transactions/batch/delete — 批量删除交易。
 *
 * 设计:.docs/web-tx-batch-actions.md
 * - 单次最多 200 条(server 上限)
 * - 整批校验并原子删除，failed 列出阻塞项
 * - 服务端走 snapshot 锁 + 一次 SyncChange broadcast,跨设备实时更新
 */
export async function batchDeleteTransactions(
  token: string,
  options: {
    ledgerId: string
    txIds: string[]
    expectedRevisions?: Record<string, number>
    baseChangeId?: number
    idempotencyKey?: string
  }
): Promise<BatchDeleteTxResponse> {
  return authedPost<BatchDeleteTxResponse>(
    `/write/ledgers/${encodeURIComponent(options.ledgerId)}/transactions/batch/delete`,
    token,
    {
      tx_ids: options.txIds,
      expected_revisions: options.expectedRevisions,
      base_change_id: options.baseChangeId ?? 0,
    },
    options.idempotencyKey
  )
}

export async function createAccount(
  token: string,
  ledgerId: string,
  baseChangeId: number,
  payload: AccountPayload,
  idempotencyKey?: string
): Promise<WriteCommitMeta> {
  return authedPost<WriteCommitMeta>(
    `/write/ledgers/${encodeURIComponent(ledgerId)}/accounts`,
    token,
    {
      base_change_id: baseChangeId,
      ...payload
    },
    idempotencyKey
  )
}

export async function updateAccount(
  token: string,
  ledgerId: string,
  accountId: string,
  baseChangeId: number,
  payload: Partial<AccountPayload>
): Promise<WriteCommitMeta> {
  return authedPatch<WriteCommitMeta>(
    `/write/ledgers/${encodeURIComponent(ledgerId)}/accounts/${encodeURIComponent(accountId)}`,
    token,
    {
      base_change_id: baseChangeId,
      ...payload
    }
  )
}

export type AccountDeletionTarget = { id: string; name: string; revision: number }
export type LinkedAccountTransaction = {
  ledger_id: string
  ledger_name: string
  tx_id: string
  revision: number
  happened_at: string
  tx_type: string
  amount: number
  currency: string
  category: string | null
  note: string | null
  side: 'account' | 'from' | 'to' | 'both'
  can_move: boolean
  other_account_id: string | null
  other_account_name: string | null
}

export type AccountDeletionPreview = {
  account_id: string
  name: string
  currency: string
  revision: number
  targets: AccountDeletionTarget[]
  transactions: LinkedAccountTransaction[]
}

export type AccountDeletionDecision = {
  ledger_id: string
  tx_id: string
  expected_revision: number
} & ({ action: 'delete' } | { action: 'move'; target_account_id: string; target_revision: number })

function accountPath(ledgerId: string, accountId: string) {
  return '/write/ledgers/' + encodeURIComponent(ledgerId) + '/accounts/' + encodeURIComponent(accountId)
}

export function previewAccountDeletion(token: string, ledgerId: string, accountId: string, signal?: AbortSignal) {
  return authedGet<AccountDeletionPreview>(accountPath(ledgerId, accountId) + '/deletion-preview', token, signal)
}

export function deleteAccount(
  token: string,
  ledgerId: string,
  accountId: string,
  baseChangeId: number,
  review?: { expected_revision: number; decisions: AccountDeletionDecision[] }
): Promise<WriteCommitMeta> {
  return authedDelete<WriteCommitMeta>(accountPath(ledgerId, accountId), token, {
    base_change_id: baseChangeId,
    ...review
  })
}

export async function createBudget(
  token: string,
  ledgerId: string,
  baseChangeId: number,
  payload: BudgetCreatePayload,
  idempotencyKey?: string,
): Promise<WriteCommitMeta> {
  return authedPost<WriteCommitMeta>(
    `/write/ledgers/${encodeURIComponent(ledgerId)}/budgets`,
    token,
    {
      base_change_id: baseChangeId,
      ...payload,
    },
    idempotencyKey,
  )
}

export async function updateBudget(
  token: string,
  ledgerId: string,
  budgetId: string,
  baseChangeId: number,
  payload: BudgetUpdatePayload,
): Promise<WriteCommitMeta> {
  return authedPatch<WriteCommitMeta>(
    `/write/ledgers/${encodeURIComponent(ledgerId)}/budgets/${encodeURIComponent(budgetId)}`,
    token,
    {
      base_change_id: baseChangeId,
      ...payload,
    },
  )
}

export async function deleteBudget(
  token: string,
  ledgerId: string,
  budgetId: string,
  baseChangeId: number,
): Promise<WriteCommitMeta> {
  return authedDelete<WriteCommitMeta>(
    `/write/ledgers/${encodeURIComponent(ledgerId)}/budgets/${encodeURIComponent(budgetId)}`,
    token,
    { base_change_id: baseChangeId },
  )
}

export async function createCategory(
  token: string,
  ledgerId: string,
  baseChangeId: number,
  payload: CategoryPayload
): Promise<WriteCommitMeta> {
  return authedPost<WriteCommitMeta>(`/write/ledgers/${encodeURIComponent(ledgerId)}/categories`, token, {
    base_change_id: baseChangeId,
    ...payload
  })
}

export async function updateCategory(
  token: string,
  ledgerId: string,
  categoryId: string,
  baseChangeId: number,
  payload: Partial<CategoryPayload>
): Promise<WriteCommitMeta> {
  return authedPatch<WriteCommitMeta>(
    `/write/ledgers/${encodeURIComponent(ledgerId)}/categories/${encodeURIComponent(categoryId)}`,
    token,
    {
      base_change_id: baseChangeId,
      ...payload
    }
  )
}

export async function reorderCategories(
  token: string,
  ledgerId: string,
  baseChangeId: number,
  items: Array<{ id: string; sort_order: number }>
): Promise<WriteCommitMeta> {
  return authedPost<WriteCommitMeta>(
    `/write/ledgers/${encodeURIComponent(ledgerId)}/categories/reorder`,
    token,
    {
      base_change_id: baseChangeId,
      items
    }
  )
}

export async function deleteCategory(
  token: string,
  ledgerId: string,
  categoryId: string,
  baseChangeId: number
): Promise<WriteCommitMeta> {
  return authedDelete<WriteCommitMeta>(
    `/write/ledgers/${encodeURIComponent(ledgerId)}/categories/${encodeURIComponent(categoryId)}`,
    token,
    { base_change_id: baseChangeId }
  )
}

export async function createTag(
  token: string,
  ledgerId: string,
  baseChangeId: number,
  payload: TagPayload
): Promise<WriteCommitMeta> {
  return authedPost<WriteCommitMeta>(`/write/ledgers/${encodeURIComponent(ledgerId)}/tags`, token, {
    base_change_id: baseChangeId,
    ...payload
  })
}

export async function updateTag(
  token: string,
  ledgerId: string,
  tagId: string,
  baseChangeId: number,
  payload: Partial<TagPayload>
): Promise<WriteCommitMeta> {
  return authedPatch<WriteCommitMeta>(
    `/write/ledgers/${encodeURIComponent(ledgerId)}/tags/${encodeURIComponent(tagId)}`,
    token,
    {
      base_change_id: baseChangeId,
      ...payload
    }
  )
}

export async function deleteTag(
  token: string,
  ledgerId: string,
  tagId: string,
  baseChangeId: number
): Promise<WriteCommitMeta> {
  return authedDelete<WriteCommitMeta>(
    `/write/ledgers/${encodeURIComponent(ledgerId)}/tags/${encodeURIComponent(tagId)}`,
    token,
    { base_change_id: baseChangeId }
  )
}

// NOTE: the old ``createWorkspaceAccount`` / ``updateWorkspaceCategory`` /
// ``deleteWorkspaceTag`` helpers that targeted /write/workspace/* have been
// removed. They were replaced by per-ledger endpoints (createAccount,
// updateCategory, deleteTag above) which carry base_change_id for conflict
// detection. The server-side /write/workspace/* routes were already unwired
// when multi-user collaboration was simplified out.

export type ReimbursementBatch = {
  base_change_id: number
  account_id: string
  account_name: string
  currency: string
  exchange_rate?: number
  happened_at: string
  note?: string | null
  allocations: {
    original_transaction_id: string
    expected_revision: number
    remaining_minor: number
    amount_minor: number
  }[]
}

export function reimburseTransactions(
  token: string,
  ledgerId: string,
  payload: ReimbursementBatch,
  requestId: string
): Promise<WriteCommitMeta> {
  return authedPost<WriteCommitMeta>(
    '/write/ledgers/' + encodeURIComponent(ledgerId) + '/reimbursements', token, payload, requestId
  )
}

export type ReimbursementUpdate = {
  base_change_id: number
  reimbursement_batch_id: string | null
  currency: string
  account_id: string | null
  account_name: string | null
  happened_at: string | null
  note?: string | null
  allocations: (ReimbursementBatch['allocations'][number] & { receipt_id: string })[]
}

export function updateReimbursementBatch(
  token: string, ledgerId: string, payload: ReimbursementUpdate, requestId: string,
): Promise<WriteCommitMeta> {
  return authedPatch<WriteCommitMeta>(
    `/write/ledgers/${encodeURIComponent(ledgerId)}/reimbursements`, token, payload, requestId,
  )
}

export type BatchEdit = {
  mode: 'append' | 'remove' | 'replace' | 'category'
  tag_ids?: string[]
  category_id?: string
}

export function batchEditTransactions(
  token: string, ledgerId: string, revisions: Record<string, number>, patch: BatchEdit, baseChangeId = 0,
): Promise<WriteCommitMeta> {
  return authedPost<WriteCommitMeta>(
    `/write/ledgers/${encodeURIComponent(ledgerId)}/transactions/batch/edit`, token,
    { ...patch, expected_revisions: revisions, base_change_id: baseChangeId },
  )
}
