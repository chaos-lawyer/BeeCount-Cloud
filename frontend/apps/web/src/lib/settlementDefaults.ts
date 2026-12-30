import { API_BASE, type ReadAccount, type ReadLedger, type ReadTransaction, type SettlementSummary } from '@beecount/api-client'
import { defaultFinancialDetails, type TxForm } from '@beecount/web-features'
import type { Operation } from '../local/db'
import { makeCacheScope, readPersistedValue, writePersistedValue } from './persistentCache'
import { filterTransactionAccounts, isSharedEditorLedger } from './shared-ledger-mappers'

function reimbursementKey(ledgerId: string, currency: string) {
  return 'reimbursementAccount:' + JSON.stringify([ledgerId, currency.trim().toUpperCase()])
}

export function lastReimbursementAccountId(userId: string | null | undefined, ledgerId: string, currency: string) {
  if (!userId || !ledgerId || !currency) return ''
  const saved = readPersistedValue<string>(makeCacheScope(API_BASE, userId), reimbursementKey(ledgerId, currency), 0)
  return saved.hit && typeof saved.value === 'string' ? saved.value : ''
}

export function rememberReimbursementAccount(
  userId: string | null | undefined, ledgerId: string, currency: string, accountId: string,
) {
  if (!userId || !ledgerId || !currency || !accountId) return
  writePersistedValue(makeCacheScope(API_BASE, userId), reimbursementKey(ledgerId, currency), accountId)
}

export function settlementPrefill(
  tx: ReadTransaction, kind: 'refund' | 'reimbursement_receipt', summary: SettlementSummary | null,
  operations: readonly Operation[] = [],
) {
  // 本地交易已叠加待同步的收款或撤销，此时在线汇总仍可能是上次同步的旧金额。
  if (summary && (summary.original_transaction_id !== tx.id || operations.some(op =>
    !op.error && op.ledgerId === tx.ledger_id && (
      op.target === tx.id || op.body.financial_details?.original_transaction_id === tx.id ||
      op.original?.financial_details?.original_transaction_id === tx.id
    )))) summary = null
  // 商家退款只扣历次退款。报销待收还需扣除已到账的报销款。
  const original = summary?.original_amount_minor ?? Math.round(tx.amount * 100)
  const refunds = summary?.receipts.reduce((sum, row) =>
    row.kind === 'refund' ? sum + row.received_minor : sum, 0) ?? tx.settlement_totals?.refund_minor ?? 0
  const closed = summary?.reimbursement_closed ?? tx.financial_details?.reimbursement_closed
  const remaining = summary?.remaining_minor ?? original - refunds - (tx.settlement_totals?.reimbursement_minor ?? 0)
  return {
    original_transaction_id: tx.id, settlement_kind: kind,
    defaultMinor: Math.max(0, kind === 'refund' ? original - refunds : closed ? 0 : remaining),
    originalAccountId: tx.account_id, originalAccountName: tx.account_name,
  }
}

export function settlementDraft(
  prefill: ReturnType<typeof settlementPrefill>, currency: string, ledger: ReadLedger,
  accounts: readonly ReadAccount[], userId: string | null,
): Partial<TxForm> {
  const { original_transaction_id, settlement_kind, defaultMinor, originalAccountId, originalAccountName } = prefill
  const candidates = filterTransactionAccounts({
    accounts, currency: currency || ledger.currency, isSharedEditor: isSharedEditorLedger(ledger),
  }).filter(row => !row.hidden && row.name.trim())
  const refund = settlement_kind === 'refund'
  const id = refund ? originalAccountId : lastReimbursementAccountId(userId, ledger.ledger_id, currency || ledger.currency)
  // 只有旧记录没有 ID 时才用唯一同名账户，失效的 ID 不得改指其它账户。
  const matches = id ? candidates.filter(row => row.id === id)
    : refund && originalAccountName ? candidates.filter(row => row.name === originalAccountName) : []
  const account = matches.length === 1 ? matches[0] : null
  return {
    tx_type: 'income', category_kind: 'income', currency,
    account_id: account?.id || '', account_name: account?.name || '',
    settlementDefaultMinor: defaultMinor,
    financial_details: { ...defaultFinancialDetails, original_transaction_id, settlement_kind },
  }
}
