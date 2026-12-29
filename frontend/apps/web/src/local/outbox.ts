import { ApiError, type ReadLedger, type TransactionBody, type WorkspaceTransaction, type WriteCommitMeta } from '@beecount/api-client'
import type { Operation, Replica } from './db'
import { projectTransaction } from './query'

export function transient(err: unknown): boolean {
  if (err instanceof ApiError) return err.status >= 500 || [408, 425, 429].includes(err.status)
  return err instanceof TypeError || err instanceof SyntaxError || (err instanceof DOMException && err.name === 'TimeoutError')
}

export function transactionPath(ledgerId: string, target: string | null) {
  return '/write/ledgers/' + encodeURIComponent(ledgerId) + '/transactions' +
    (target ? '/' + encodeURIComponent(target) : '')
}

export function overlay(ledger: ReadLedger, uid: string, base: WorkspaceTransaction[], pending: Operation[]) {
  const edits = pending.filter(o => o.ledgerId === ledger.ledger_id && !o.error)
  if (!edits.length) return base
  const rows = new Map(base.map(row => [row.id, row]))
  for (const op of edits) {
    if (op.method === 'DELETE') rows.delete(op.target)
    else if (op.method === 'POST' || rows.has(op.target)) {
      rows.set(op.target, projectTransaction(ledger, uid, op.target, op.body, rows.get(op.target)))
    }
  }
  return [...rows.values()]
}

export function enqueue(db: Replica, ledger: ReadLedger, target: string | null, method: Operation['method'],
  body: TransactionBody, original?: WorkspaceTransaction) {
  return db.mutate((ops, store) => {
    const prior = ops.find(op => op.ledgerId === ledger.ledger_id && op.target === target)
    if (prior?.attempted || prior?.error || prior?.method === 'DELETE') {
      throw new ApiError('已有待确认的修改，请先在同步面板中处理', { status: 409, code: 'PENDING_TRANSACTION' })
    }
    if (target && !original && !prior) {
      throw new ApiError('找不到原交易，请先同步', { status: 409, code: 'TX_NOT_FOUND' })
    }
    if (prior && method === 'DELETE' && prior.method === 'POST') {
      store.delete(prior.id)
      return null
    }
    // 第一次发出后即冻结请求体和 key，响应丢失时只能原样重放。
    const id = prior?.id ?? crypto.randomUUID()
    const revision = prior?.body.expected_revision ?? body.expected_revision ?? original?.revision
    const create = !target || prior?.method === 'POST'
    const op: Operation = {
      id, ledgerId: ledger.ledger_id, ledgerName: ledger.ledger_name, target: target ?? 'local:' + id,
      method: create ? 'POST' : method, created: prior?.created ?? Date.now(),
      original: prior?.original ?? original,
      body: method === 'DELETE' ? { base_change_id: body.base_change_id, expected_revision: revision }
        : { ...prior?.body, ...body, expected_revision: create ? undefined : revision },
    }
    store.put(op)
    return op
  })
}

type Send = (path: string, method: Operation['method'], body: TransactionBody, key: string) => Promise<WriteCommitMeta>

export async function sendOperation(db: Replica, uid: string, ledger: ReadLedger, id: string, send: Send, immediate = false) {
  const op = await db.mutate((ops, store) => {
    const item = ops.find(o => o.id === id)
    if (!item || item.error) return
    store.put({ ...item, attempted: true })
    return item
  })
  if (!op) return
  const path = transactionPath(op.ledgerId, op.method === 'POST' ? null : op.target)
  let ack: WriteCommitMeta
  try {
    if (ledger.role === 'viewer') throw new ApiError('Permission denied', { status: 403, code: 'PERMISSION_DENIED' })
    ack = await send(path, op.method, op.body, 'web-tx:' + op.id)
  } catch (err) {
    if (!(err instanceof ApiError) || transient(err) || err.status === 401) throw err
    const rejectNow = immediate && err.status !== 409 && !op.attempted
    await db.mutate((ops, store) => {
      if (!ops.some(o => o.id === id)) return
      if (rejectNow) store.delete(id)
      else store.put({ ...op, attempted: true, error: err.code || 'HTTP_' + err.status })
    })
    if (rejectNow) throw err
    return
  }
  // 成功后交易替换与移出队列在同一事务中完成。游标仍由完整的增量拉取推进。
  if (!ack || !Number.isSafeInteger(ack.new_change_id) || ack.ledger_id !== op.ledgerId ||
    (op.method !== 'DELETE' && !ack.entity_id)) throw new TypeError('Invalid write receipt')
  const row = op.method === 'DELETE' ? undefined : projectTransaction(ledger, uid, ack.entity_id!, op.body, op.original)
  await db.acknowledge(op, ack.new_change_id, row && { ...row, revision: ack.new_change_id, last_change_id: ack.new_change_id })
  return ack
}
