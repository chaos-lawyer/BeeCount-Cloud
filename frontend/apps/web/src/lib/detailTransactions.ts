import type { ReadLedger, ReadTransaction, WorkspaceTransaction, WorkspaceTransactionPage } from '@beecount/api-client'

/** A detail list can span several ledgers with different roles, including duplicate sync IDs. */
export function detailTransactionActions(
  ledgers: Pick<ReadLedger, 'ledger_id' | 'role'>[],
  edit: (tx: WorkspaceTransaction) => void,
  remove: (tx: WorkspaceTransaction) => void,
) {
  const writable = new Set(ledgers
    .filter(({ role }) => role === 'owner' || role === 'editor')
    .map(({ ledger_id }) => ledger_id))
  function canManage(row: ReadTransaction): row is WorkspaceTransaction {
    return Boolean(row.id && row.ledger_id && writable.has(row.ledger_id))
  }
  return {
    canManage,
    onEdit: (row: ReadTransaction) => { if (canManage(row)) edit(row) },
    onDelete: (row: ReadTransaction) => { if (canManage(row)) remove(row) },
  }
}

export type DetailTransactionActions = ReturnType<typeof detailTransactionActions>

/** Preserve the loaded range on edit/delete. Stop an obsolete refresh on scope changes. */
export async function loadDetailRange(
  offset: number,
  limit: number,
  fetchPage: (offset: number, limit: number) => Promise<WorkspaceTransactionPage>,
  isCurrent: () => boolean,
) {
  const items: WorkspaceTransaction[] = []
  let total = 0
  do {
    const page = await fetchPage(offset + items.length, Math.min(2000, limit - items.length))
    if (!isCurrent()) return null
    total = page.total
    if (!page.items.length) break
    items.push(...page.items)
  } while (items.length < limit && offset + items.length < total)
  return { items, total }
}
