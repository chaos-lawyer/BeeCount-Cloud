import {
  API_BASE, ApiError, authedFetch, extractApiError, getStoredUserId,
  type LocalData, type ReadLedger, type TransactionBody, type WriteCommitMeta,
} from '@beecount/api-client'
import { clearPersistedUserCache, makeCacheScope } from '../lib/persistentCache'
import { isMember, LocalDataView } from './data'
import { Replica, type Operation } from './db'
import { pullLedger } from './feed'
import { enqueue, sendOperation, transactionPath, transient } from './outbox'

export type SyncState = {
  online: boolean
  syncing: boolean
  lastSync: number
  failed: boolean
  unavailable: boolean
  operations: Operation[]
}

type Publish = (patch: Partial<SyncState>) => void

const snapshotRoute = /^\/(?:ledgers\/[^/]+\/shared-resources|read\/(?:exchange-rates|exchange-rate-overrides|workspace\/net-worth-history|ledgers\/[^/]+\/budgets\/usage))(?:\?|$)/

export class Workspace implements LocalData {
  private readonly db: Replica
  private readonly view: LocalDataView
  private readonly abort = new AbortController()
  private readonly channel?: BroadcastChannel
  private timer?: number
  private retry = 0
  private stopped = false
  private unavailable = false
  private dirty = false
  private rebuild = false
  private running = false
  private again = false
  private generation = 0
  private readonly requests = new Map<string, Promise<unknown>>()
  private directory?: Promise<ReadLedger[]>
  private visibleLedgers?: ReadLedger[]
  private readonly ready: Promise<void>

  constructor(readonly uid: string, public token: string, private publish: Publish) {
    const scope = makeCacheScope(API_BASE, uid)
    this.db = new Replica(scope)
    this.view = new LocalDataView(this.db, uid)
    if (typeof BroadcastChannel !== 'undefined') {
      this.channel = new BroadcastChannel('beecount:local:' + scope)
      this.channel.onmessage = event => {
        if (event.data === 'clear') this.purgePages()
        else this.visibleLedgers = undefined
        this.view.invalidate()
        void this.notify(false).catch(() => {})
      }
    }
    this.ready = Promise.all([this.db.get<number>('lastSync'), this.db.operations()]).then(([lastSync, operations]) => {
      this.update({ lastSync: lastSync || 0, operations })
    }).catch(() => this.disable())
    window.addEventListener('online', this.resume)
    window.addEventListener('offline', this.offline)
    document.addEventListener('visibilitychange', this.visible)
    this.schedule(100)
  }

  private update(patch: Partial<SyncState>) {
    if (!this.stopped) this.publish(patch)
  }

  private disable() {
    this.unavailable = true
    this.update({ unavailable: true })
  }

  private resume = () => { this.update({ online: true }); this.schedule(0) }
  private offline = () => { this.update({ online: false }); clearTimeout(this.timer) }
  private visible = () => { if (!document.hidden) this.schedule(150) }

  dispose() {
    this.stopped = true
    this.abort.abort()
    clearTimeout(this.timer)
    window.removeEventListener('online', this.resume)
    window.removeEventListener('offline', this.offline)
    document.removeEventListener('visibilitychange', this.visible)
    this.channel?.close()
    this.db.close()
  }

  private check() {
    this.abort.signal.throwIfAborted()
    const stored = getStoredUserId()
    if (stored && stored !== this.uid) throw new DOMException('Session changed', 'AbortError')
  }

  private async request<T>(path: string, method = 'GET', body?: TransactionBody, key?: string): Promise<T> {
    this.check()
    const controller = new AbortController()
    const cancel = () => controller.abort()
    this.abort.signal.addEventListener('abort', cancel)
    const timeout = setTimeout(() => controller.abort(new DOMException('Request timeout', 'TimeoutError')), 45000)
    try {
      const response = await authedFetch(path, this.token, {
        method, cache: 'no-store', signal: controller.signal,
        headers: key ? { 'Content-Type': 'application/json', 'Idempotency-Key': key } : { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!response.ok) throw await extractApiError(response)
      const result = await response.json()
      this.check()
      return result
    } finally {
      clearTimeout(timeout)
      this.abort.signal.removeEventListener('abort', cancel)
    }
  }

  private purgePages(rows?: ReadLedger[]) {
    this.visibleLedgers = rows
    this.generation++
    this.view.invalidate()
    this.requests.clear()
    clearPersistedUserCache(this.uid)
    window.dispatchEvent(new CustomEvent('beecount:local-clear', { detail: rows }))
  }

  async removeLedger(id: string) {
    this.check()
    if (this.unavailable) return
    this.changed()
    this.generation++
    this.directory = undefined
    this.visibleLedgers = this.visibleLedgers?.filter(row => row.ledger_id !== id)
    await this.ready
    if (await this.db.removeLedger(id)) {
      const rows = this.visibleLedgers || await this.db.ledgers()
      this.check()
      this.purgePages(rows)
      this.channel?.postMessage('clear')
      await this.notify(false)
    }
  }

  private async loadLedgers() {
    const generation = this.generation
    const list = await this.request<ReadLedger[]>('/read/ledgers')
    const allowed = list.filter(isMember)
    const previous = await this.db.ledgers()
    if (generation !== this.generation) throw new DOMException('Access changed', 'AbortError')
    const revoked = previous?.filter(row => !allowed.some(l => l.ledger_id === row.ledger_id)) ?? []
    if (revoked.length) {
      await this.db.clear(false, revoked.map(row => row.ledger_id))
      if (generation !== this.generation) throw new DOMException('Access changed', 'AbortError')
    }
    this.check()
    this.visibleLedgers = list
    await this.db.put('ledgers', allowed)
    await this.db.put('adminView', list.length !== allowed.length)
    this.check()
    if (generation !== this.generation) throw new DOMException('Access changed', 'AbortError')
    if (revoked.length) {
      this.purgePages(list)
      this.channel?.postMessage('clear')
    } else {
      window.dispatchEvent(new CustomEvent('beecount:local-ledgers', { detail: list }))
    }
    return list
  }

  private ledgers() {
    if (!this.directory) {
      const request = this.loadLedgers().finally(() => {
        if (this.directory === request) this.directory = undefined
      })
      this.directory = request
    }
    return this.directory
  }

  private snapshot = (path: string) => {
    const existing = this.requests.get(path)
    if (existing) return existing
    const generation = this.generation
    const readAll = async () => {
      const value = await this.request<unknown>(path)
      if (path.endsWith('limit=5000') && Array.isArray(value)) {
        while (value.length && value.length % 5000 === 0) {
          const more = await this.request<unknown[]>(path + '&offset=' + value.length)
          if (!more.length) break
          value.push(...more)
        }
      }
      if (generation !== this.generation) throw new DOMException('Access changed', 'AbortError')
      await this.db.put(path, { time: Date.now(), value })
      return value
    }
    const promise = readAll().finally(() => { if (this.requests.get(path) === promise) this.requests.delete(path) })
    this.requests.set(path, promise)
    return promise
  }

  async read(path: string, fallback: () => Promise<unknown>, signal?: AbortSignal): Promise<unknown> {
    if (!path.startsWith('/read/') && !snapshotRoute.test(path)) return fallback()
    await this.ready
    this.check()
    if (this.unavailable) return fallback()
    signal?.throwIfAborted()
    const generation = this.generation
    const detail = /^\/read\/ledgers\/([^/]+)(?:\/change-id)?$/.exec(path)
    try {
      if (path === '/read/ledgers') {
        const local = (navigator.onLine && this.visibleLedgers) || await this.db.ledgers()
        if (generation !== this.generation) throw new DOMException('Access changed', 'AbortError')
        if (local && (!navigator.onLine || !this.dirty)) return local
        if (navigator.onLine) {
          try { return await this.ledgers() } catch (err) { if (!transient(err)) throw err }
        }
        if (generation !== this.generation) throw new DOMException('Access changed', 'AbortError')
        return local ?? fallback()
      }
      if (detail) {
        const id = decodeURIComponent(detail[1])
        const ledger = (await this.db.ledgers())?.find(l => l.ledger_id === id)
        const point = await this.db.checkpoint(id)
        if (ledger && point) {
          if (navigator.onLine) {
            try { return await fallback() } catch (err) { if (!transient(err)) throw err }
          }
          return { ...ledger, source_change_id: point.source_change_id }
        }
        return fallback()
      }
      if (this.visibleLedgers?.some(l => !isMember(l)) && path.startsWith('/read/workspace/') &&
        !new URLSearchParams(path.split('?')[1]).has('ledger_id') && /workspace\/(transactions|analytics|ledger-counts)/.test(path)) return fallback()
      if (!this.dirty || !navigator.onLine) {
        const value = await this.view.query(path)
        this.check()
        signal?.throwIfAborted()
        if (generation !== this.generation) throw new DOMException('Access changed', 'AbortError')
        if (value !== undefined) return value
      }
      if (snapshotRoute.test(path)) {
        const id = /^\/(?:read\/)?ledgers\/([^/]+)\//.exec(path)?.[1]
        const user = new URLSearchParams(path.split('?')[1]).get('user_id')
        if ((user && user !== this.uid) || (id && !(await this.db.ledgers())?.some(l => l.ledger_id === decodeURIComponent(id)))) return fallback()
        const cached = await this.view.cached(path)
        if (cached !== undefined && (!navigator.onLine || (!this.dirty && path.endsWith('/shared-resources')))) return cached
        try { return await this.snapshot(path) } catch (err) {
          if (cached !== undefined && transient(err)) return cached
          throw err
        }
      }
    } catch (err) {
      if (!(err instanceof DOMException) || ['AbortError', 'TimeoutError'].includes(err.name)) throw err
      this.disable()
    }
    return fallback()
  }

  private async notify(broadcast = true) {
    const operations = await this.db.operations()
    this.check()
    this.update({ operations })
    window.dispatchEvent(new Event('beecount:local-data'))
    if (broadcast) this.channel?.postMessage('data')
  }

  schedule(delay = 200, rebuild = false) {
    this.rebuild ||= rebuild
    if (this.stopped || this.unavailable || !navigator.onLine) return
    clearTimeout(this.timer)
    this.timer = window.setTimeout(() => { void this.sync() }, delay)
  }

  changed() {
    this.dirty = true
    this.schedule()
  }

  private async locked<T>(key: string, run: () => Promise<T>): Promise<T> {
    return navigator.locks ? await navigator.locks.request(this.db.scope + ':' + key, { signal: this.abort.signal }, run) : run()
  }

  private send = (path: string, method: string, body: TransactionBody, key: string) =>
    this.request<WriteCommitMeta>(path, method, body, key)

  private async sync() {
    await this.ready
    if (this.running) { this.again = true; return }
    if (!navigator.onLine || this.stopped || this.unavailable) return
    this.running = true
    this.update({ syncing: true })
    const rebuild = this.rebuild
    this.rebuild = false
    try {
      await this.locked('sync', async () => {
        // 验证账本成员和版本。无变化时仅传版本号，不再用 /sync/pull 下载整段历史。
        const version = await this.request<{ ledgers: { ledger_id: string; cursor: number }[]; user_cursor: number }>('/read/local-version')
        if (!Array.isArray(version?.ledgers)) throw new ApiError('Unsupported local version', { status: 404 })
        const fingerprint = JSON.stringify(version)
        const previous = await this.db.ledgers()
        const pending = await this.db.operations()
        const same = fingerprint === await this.db.get<string>('version')
        if (same && previous && !rebuild && !this.dirty && !pending.length &&
          (this.visibleLedgers || !await this.db.get<boolean>('adminView'))) {
          this.retry = 0
          this.update({ lastSync: Date.now(), failed: false, online: navigator.onLine })
          return
        }
        const ledgers = (await this.ledgers()).filter(isMember)
        let changed = this.dirty || rebuild || !previous || !!pending.length || !same
        this.dirty = false
        const touched = new Set<string>()
        for (const op of pending) {
          if (op.error) continue
          const ledger = ledgers.find(l => l.ledger_id === op.ledgerId)
          if (!ledger) {
            await this.db.mutate((ops, store) => {
              if (ops.some(o => o.id === op.id)) store.put({ ...op, error: 'LEDGER_NOT_FOUND' })
            })
            continue
          }
          await this.locked(op.id, () => sendOperation(this.db, this.uid, ledger, op.id, this.send))
          touched.add(ledger.ledger_id)
          this.view.invalidate(ledger.ledger_id)
        }
        const active = localStorage.getItem('beecount.active-ledger.' + this.uid)
        for (const ledger of [...ledgers].sort((a, b) => Number(b.ledger_id === active) - Number(a.ledger_id === active))) {
          const id = ledger.ledger_id
          const local = await this.db.checkpoint(id)
          const remote = version.ledgers.find(row => row.ledger_id === id)
          const upToDate = local && remote && local.cursor === remote.cursor && !rebuild && !touched.has(id)
          const updated = !upToDate && await pullLedger(this.db, id, path => this.request(path), rebuild)
          const key = 'warm:' + id
          const cursor = (await this.db.checkpoint(id))!.cursor
          if (updated || touched.has(id) || (await this.db.get<number>(key)) !== cursor) {
            changed = true
            this.view.invalidate(id)
            await this.view.warm(id, !!ledger.is_shared, this.snapshot)
            await this.db.put(key, cursor)
          }
        }
        if (changed || !await this.db.get('lastSync')) await this.view.warm(undefined, false, this.snapshot)
        if (touched.size) await this.ledgers()
        for (const op of await this.db.operations()) {
          if (op.error !== 'REVISION_CONFLICT') continue
          const current = await this.db.row(op.ledgerId, op.target)
          await this.db.mutate((ops, store) => {
            if (ops.some(o => o.id === op.id)) store.put({ ...op, current: current ?? null })
          })
        }
        const lastSync = Date.now()
        // 版本检查早于补传。补传会产生新的修订号，下次检查会自然核对这批写入。
        await this.db.put('version', fingerprint)
        await this.db.put('lastSync', lastSync)
        this.retry = 0
        this.update({ lastSync, failed: false, online: navigator.onLine })
        if (changed) await this.notify()
      })
    } catch (err) {
      if (this.stopped) return
      this.rebuild ||= rebuild
      if (err instanceof ApiError && err.status === 404 && err.code !== 'LEDGER_NOT_FOUND') this.disable()
      if (err instanceof DOMException && ['QuotaExceededError', 'InvalidStateError', 'SecurityError'].includes(err.name)) this.disable()
      this.update({ failed: true, online: navigator.onLine })
      this.update({ operations: await this.db.operations().catch(() => []) })
      this.schedule(Math.min(120000, 3000 * 2 ** this.retry++))
    } finally {
      this.running = false
      this.update({ syncing: false })
      if (this.again) { this.again = false; this.schedule() }
    }
  }

  async transaction(ledgerId: string, txId: string | null, method: Operation['method'], body: TransactionBody): Promise<WriteCommitMeta> {
    await this.ready
    this.check()
    const ledger = !this.unavailable && (await this.db.ledgers())?.find(l => l.ledger_id === ledgerId)
    const original = ledger && txId ? await this.db.row(ledgerId, txId) : undefined
    if (!ledger || ledger.role === 'viewer' || !crypto.randomUUID || !(await this.db.checkpoint(ledgerId)) ||
      (txId && !original && !txId.startsWith('local:'))) {
      const result = await this.request<WriteCommitMeta>(transactionPath(ledgerId, txId), method, body)
      this.changed()
      return result
    }
    const op = await enqueue(this.db, ledger, txId, method, body, original)
    this.update({ operations: await this.db.operations() })
    try {
      if (op && navigator.onLine) {
        try {
          const ack = await this.locked(op.id, () => sendOperation(this.db, this.uid, ledger, op.id, this.send, true))
          if (ack) return ack
        } catch (err) {
          if (!transient(err)) throw err
          this.update({ failed: true })
        }
      }
      return {
        pending: !!op, entity_id: op?.target ?? txId, ledger_id: ledgerId,
        base_change_id: body.base_change_id, new_change_id: body.base_change_id,
        idempotency_replayed: false, server_timestamp: new Date().toISOString(),
      }
    } finally {
      this.view.invalidate(ledgerId)
      if (!this.stopped) { await this.notify(); this.schedule() }
    }
  }

  async beforeLogout() {
    await this.ready
    if (!this.unavailable) this.update({ operations: await this.db.operations() })
  }

  async resolve(id: string, revision?: number) {
    this.check()
    await this.locked(id, () => this.db.mutate((ops, store) => {
      const op = ops.find(o => o.id === id)
      if (!op) return
      if (revision !== undefined) {
        if (!op.current || revision !== op.current.revision || op.error !== 'REVISION_CONFLICT') return
        store.put({ ...op, id: crypto.randomUUID(), attempted: false, error: undefined,
          body: { ...op.body, expected_revision: revision }, original: op.current, current: undefined })
      }
      store.delete(id)
    }))
    await this.notify()
    this.schedule(0)
  }
}
