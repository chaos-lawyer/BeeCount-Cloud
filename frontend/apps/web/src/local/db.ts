import type { ReadLedger, TransactionBody, WorkspaceTransaction } from '@beecount/api-client'

export type Operation = {
  id: string
  ledgerId: string
  ledgerName: string
  target: string
  method: 'POST' | 'PATCH' | 'DELETE'
  body: TransactionBody
  created: number
  attempted?: boolean
  original?: WorkspaceTransaction
  error?: string
  current?: WorkspaceTransaction | null
}

export type Checkpoint = { cursor: number; source_change_id: number }
export type Snapshot<T> = { time: number; value: T }
type Store = 'data' | 'rows' | 'outbox'

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export class Replica {
  private readonly connection: Promise<IDBDatabase>
  private closed = false

  constructor(readonly scope: string) {
    this.connection = new Promise((resolve, reject) => {
      const request = indexedDB.open('beecount:web:' + scope, 1)
      request.onupgradeneeded = () => {
        const db = request.result
        db.createObjectStore('data')
        db.createObjectStore('rows', { keyPath: ['ledger_id', 'id'] }).createIndex('ledger', 'ledger_id')
        db.createObjectStore('outbox', { keyPath: 'id' }).createIndex('created', 'created')
      }
      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        request.result.onversionchange = () => this.close()
        resolve(request.result)
      }
    })
  }

  close() {
    this.closed = true
    void this.connection.then(db => db.close(), () => {})
  }

  // 网络请求在事务外完成。只有 oncomplete 以后才向调用方承诺数据已经落盘。
  private async run<T>(names: Store[], mode: IDBTransactionMode, fn: (tx: IDBTransaction) => Promise<T>) {
    const db = await this.connection
    if (this.closed) throw new DOMException('Session closed', 'AbortError')
    const tx = db.transaction(names, mode)
    const committed = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve()
      tx.onabort = () => reject(tx.error ?? new DOMException('Database transaction aborted', 'AbortError'))
    })
    try {
      const value = await fn(tx)
      await committed
      return value
    } catch (err) {
      try { tx.abort() } catch { /* already aborted */ }
      await committed.catch(() => {})
      throw err
    }
  }

  get<T>(key: string): Promise<T | undefined> {
    return this.run(['data'], 'readonly', tx => result(tx.objectStore('data').get(key)))
  }

  put(key: string, value: unknown) {
    return this.run(['data'], 'readwrite', async tx => { tx.objectStore('data').put(value, key) })
  }

  ledgers() { return this.get<ReadLedger[]>('ledgers') }
  checkpoint(id: string) { return this.get<Checkpoint>('cursor:' + id) }

  rows(id: string): Promise<WorkspaceTransaction[]> {
    return this.run(['rows'], 'readonly', tx => result(tx.objectStore('rows').index('ledger').getAll(id)))
  }

  row(id: string, target: string): Promise<WorkspaceTransaction | undefined> {
    return this.run(['rows'], 'readonly', tx => result(tx.objectStore('rows').get([id, target])))
  }

  apply(id: string, checkpoint: Checkpoint, reset: boolean, items: WorkspaceTransaction[], deleted: string[]) {
    return this.run(['data', 'rows'], 'readwrite', async tx => {
      const rows = tx.objectStore('rows')
      if (reset) rows.delete(IDBKeyRange.bound([id], [id, []]))
      for (const target of deleted) rows.delete([id, target])
      for (const row of items) {
        if (row.ledger_id !== id) throw new Error('Unexpected ledger in local changes')
        rows.put(row)
      }
      tx.objectStore('data').put(checkpoint, 'cursor:' + id)
    })
  }

  operations(): Promise<Operation[]> {
    return this.run(['outbox'], 'readonly', tx => result(tx.objectStore('outbox').index('created').getAll()))
  }

  // 跨标签页原子地创建、合并或锁定一笔待写入的账。
  mutate<T>(fn: (ops: Operation[], store: IDBObjectStore, rows: IDBObjectStore) => T) {
    return this.run(['outbox', 'rows'], 'readwrite', async tx => {
      const store = tx.objectStore('outbox')
      return fn(await result(store.index('created').getAll()), store, tx.objectStore('rows'))
    })
  }

  // 迟到的写入回执不得回滚已经通过增量拉取安装的新版（含删除）。
  acknowledge(op: Operation, changeId: number, row?: WorkspaceTransaction) {
    return this.run(['outbox', 'rows', 'data'], 'readwrite', async tx => {
      const store = tx.objectStore('outbox')
      if (!await result(store.get(op.id))) return
      const cursor: Checkpoint | undefined = await result(tx.objectStore('data').get('cursor:' + op.ledgerId))
      if (cursor && cursor.source_change_id < changeId) {
        if (row) tx.objectStore('rows').put(row)
        else tx.objectStore('rows').delete([op.ledgerId, op.target])
      }
      store.delete(op.id)
    })
  }

  // 删除或退出的回执先于下一次目录同步生效。只移除对应流水及队列，
  // 失效跨账本汇总，其他账本的流水与游标应当仍可离线使用。
  removeLedger(id: string) {
    return this.run(['data', 'rows', 'outbox'], 'readwrite', async tx => {
      const data = tx.objectStore('data')
      const ledgers: ReadLedger[] | undefined = await result(data.get('ledgers'))
      if (!ledgers?.some(row => row.ledger_id === id)) return false
      data.put(ledgers.filter(row => row.ledger_id !== id), 'ledgers')
      data.delete('version')
      data.delete('cursor:' + id)
      data.delete('warm:' + id)
      for (const key of await result(data.getAllKeys())) {
        if (typeof key !== 'string' || !key.startsWith('/')) continue
        const [path, query] = key.split('?')
        const scope = /^\/(?:read\/)?ledgers\/([^/]+)\//.exec(path)?.[1]
        const ledgerId = scope ? decodeURIComponent(scope) : new URLSearchParams(query).get('ledger_id')
        if (!ledgerId || ledgerId === id) data.delete(key)
      }
      tx.objectStore('rows').delete(IDBKeyRange.bound([id], [id, []]))
      const outbox = tx.objectStore('outbox')
      for (const op of await result<Operation[]>(outbox.getAll())) {
        if (op.ledgerId === id) outbox.delete(op.id)
      }
      return true
    })
  }

  // 撤权时同时清空跨账本汇总、游标和流水，防止通过账户明细读回旧数据。
  clear(discard: boolean, revoked: string[] = []) {
    return this.run(['data', 'rows', 'outbox'], 'readwrite', async tx => {
      tx.objectStore('data').clear()
      tx.objectStore('rows').clear()
      const outbox = tx.objectStore('outbox')
      if (discard) outbox.clear()
      else if (revoked.length) {
        for (const op of await result<Operation[]>(outbox.getAll())) {
          if (revoked.includes(op.ledgerId)) outbox.delete(op.id)
        }
      }
    })
  }
}
