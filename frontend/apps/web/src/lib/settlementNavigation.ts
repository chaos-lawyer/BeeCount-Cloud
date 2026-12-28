import { fetchWorkspaceTransactions, type WorkspaceTransaction } from '@beecount/api-client'

export type SettlementTarget =
  | { kind: 'expense'; id: string }
  | { kind: 'refund' | 'reimbursement_receipt'; id: string; originalId: string }

/** Links never use the active ledger, current page, category name or a fuzzy search. */
export async function loadSettlementTarget(token: string, ledgerId: string, target: SettlementTarget) {
  if (!ledgerId || !target.id) return null
  const { items } = await fetchWorkspaceTransactions(token, { ledgerId, txSyncId: target.id, limit: 1 })
  const row = items[0]
  if (!row || row.ledger_id !== ledgerId || row.id !== target.id || row.reimbursement_group?.length) return null
  if (target.kind === 'expense') return row.tx_type === 'expense' ? row : null
  return row.tx_type === 'income' && row.financial_details?.settlement_kind === target.kind &&
    row.financial_details.original_transaction_id === target.originalId ? row : null
}

/** Avoid a growing loop when the user follows original → receipt → original.
 * A group is never the same page as the first receipt, even when IDs match. */
export function followSettlement(history: WorkspaceTransaction[], next: WorkspaceTransaction) {
  const index = history.findIndex(item =>
    !item.reimbursement_group?.length && item.id === next.id && item.ledger_id === next.ledger_id)
  return [...(index < 0 ? history : history.slice(0, index)), next]
}
