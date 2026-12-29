import type { WorkspaceTransaction } from '@beecount/api-client'
import type { Checkpoint, Replica } from './db'

export type Page = Checkpoint & {
  items: WorkspaceTransaction[]
  deleted_ids: string[]
  reset: boolean
  dictionaries_changed: boolean
  next_after: string | null
}

export async function pullLedger(db: Replica, id: string, fetchPage: (path: string) => Promise<Page>, rebuild = false): Promise<boolean> {
  const start = rebuild ? undefined : await db.checkpoint(id)
  const since = start?.cursor ?? 0
  const items: WorkspaceTransaction[] = []
  const deleted: string[] = []
  let first: Page | undefined
  let after: string | null = null
  do {
    const params = new URLSearchParams({ since: String(since), limit: '500' })
    if (after) params.set('after', after)
    const page = await fetchPage('/read/ledgers/' + encodeURIComponent(id) + '/local-changes?' + params)
    if (!first) first = page
    if (!Number.isSafeInteger(page.cursor) || page.cursor !== first.cursor || page.source_change_id !== first.source_change_id ||
      (after && after === page.next_after) || (!since && !first.reset)) throw new Error('Invalid replica cursor')
    items.push(...page.items)
    deleted.push(...page.deleted_ids)
    after = page.next_after
  } while (after)

  if (!first.reset && !deleted.length && !items.length && since === first.cursor) return false
  // 移动端压缩过的历史没有保留收款原来的关联。删除或改挂时恢复完整的结算关系。
  if (!first.reset) {
    const links = new Map(items.map(row => [row.id, row.financial_details?.original_transaction_id]))
    const ids = [...deleted, ...links.keys()]
    if (ids.length > 500) return pullLedger(db, id, fetchPage, true)
    const previous = await Promise.all(ids.map(target => db.row(id, target)))
    if (previous.some(row => row?.financial_details?.original_transaction_id &&
      row.financial_details.original_transaction_id !== links.get(row.id))) return pullLedger(db, id, fetchPage, true)
  }
  await db.apply(id, { cursor: first.cursor, source_change_id: first.source_change_id }, first.reset, items, deleted)
  return !start || since !== first.cursor || !!items.length || !!deleted.length
}
