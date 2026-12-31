import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { API_BASE, type ReadLedger, type ReimbursementReceipt, type TransactionBody, type WorkspaceTransaction, type WorkspaceTransactionPage } from '@beecount/api-client'
import { projectTransaction } from './query'
import { Workspace, type SyncState } from './workspace'

const ledger: ReadLedger = {
  ledger_id: 'book', ledger_name: '家庭', currency: 'CNY', role: 'owner',
  transaction_count: 1, income_total: 0, expense_total: 10, balance: -10,
  exported_at: null, updated_at: '2026-01-01T00:00:00Z',
}
const body: TransactionBody = {
  tx_type: 'expense', amount: 10, happened_at: '2026-01-12T00:00:00Z', base_change_id: 1,
}

function setup() {
  const net = { onLine: true }
  const server = { uid: 'alice', role: 'owner', revision: 1, amount: 10, writeStatus: 200,
    items: undefined as WorkspaceTransaction[] | undefined,
    preferences: undefined as ReadLedger['category_preferences'] }
  const storage = { getItem: (key: string) => key === 'beecount.user_id.' + API_BASE ? server.uid : null }
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  vi.stubGlobal('BroadcastChannel', undefined)
  vi.stubGlobal('navigator', net)
  vi.stubGlobal('localStorage', storage)
  vi.stubGlobal('document', new EventTarget())
  vi.stubGlobal('window', Object.assign(new EventTarget(), { localStorage: storage, setTimeout }))
  const paths: string[] = []
  const writes: { key: string | null; body: TransactionBody }[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (!net.onLine) throw new TypeError('offline')
    const path = url.slice(API_BASE.length).split('?')[0]
    paths.push(path)
    if (path === '/read/local-version') {
      return Response.json({ ledgers: [{ ledger_id: 'book', cursor: server.revision, role: server.role }], user_cursor: 1 })
    }
    if (path === '/read/ledgers') return Response.json([{ ...ledger, role: server.role, is_member: true, category_preferences: server.preferences }])
    if (path === '/read/ledgers/book/local-changes') {
      const row = projectTransaction(ledger, 'alice', 'tx', { ...body, amount: server.amount })
      return Response.json({
        cursor: server.revision, source_change_id: server.revision, next_after: null, deleted_ids: [],
        reset: url.includes('since=0'), items: server.items ?? (server.preferences ? [] : [{ ...row, revision: server.revision }]),
      })
    }
    if (path === '/write/ledgers/book/transactions/tx') {
      const payload = JSON.parse(String(init.body))
      writes.push({ key: new Headers(init.headers).get('Idempotency-Key'), body: payload })
      if (server.writeStatus !== 200) return Response.json({}, { status: server.writeStatus })
      if (payload.expected_revision !== server.revision) {
        return Response.json({ error_code: 'REVISION_CONFLICT' }, { status: 409 })
      }
      server.amount = payload.amount
      return Response.json({ ledger_id: 'book', entity_id: 'tx', new_change_id: ++server.revision })
    }
    return Response.json([])
  })

  let finish: () => void
  const state: Partial<SyncState> = {}
  function start() {
    Object.assign(state, { online: net.onLine, operations: [], lastSync: 0 })
    return new Workspace('alice', 'access', patch => {
      Object.assign(state, patch)
      if (patch.syncing === false) finish()
    })
  }
  let workspace = start()
  // 仅推进调度计时器。等待真实 Workspace 完成 IDB 事务和最终状态发布。
  async function cycle(delay = 0) {
    const done = new Promise<void>(resolve => { finish = resolve })
    await vi.advanceTimersByTimeAsync(delay)
    await done
  }
  const connect = (online: boolean) => {
    net.onLine = online
    window.dispatchEvent(new Event(online ? 'online' : 'offline'))
  }
  const fallback = async () => { throw new Error('unexpected fallback') }
  const read = (query = '') => workspace.read('/read/workspace/transactions?ledger_id=book' + query, fallback) as Promise<WorkspaceTransactionPage>
  const readBatch = () => workspace.read('/read/ledgers/book/reimbursements/r2', fallback) as Promise<ReimbursementReceipt[]>
  const ledgers = () => workspace.read('/read/ledgers', fallback) as Promise<ReadLedger[]>
  const edit = () => workspace.transaction('book', 'tx', 'PATCH', { base_change_id: 1, amount: 20 })
  return {
    state, server, writes, paths, cycle, connect, read, readBatch, edit, ledgers,
    syncNow: () => workspace.schedule(0),
    changed: () => workspace.changed(),
    removeLedger: (id: string) => workspace.removeLedger(id),
    resolve: (id: string, revision?: number) => workspace.resolve(id, revision),
    restart: () => { workspace.dispose(); workspace = start() },
    stop: () => workspace.dispose(),
  }
}

describe('Workspace 本地读取、恢复联网与冲突处理', () => {
  let app: ReturnType<typeof setup>
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    app = setup()
    await app.cycle(100)
    expect(app.state).toMatchObject({ syncing: false, failed: false, online: true, operations: [] })
  })
  afterEach(() => {
    app.stop()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('恢复可见时版本未变只检查版本，重开后也不下载流水，切换用户立即停止旧会话读取', async () => {
    expect(app.state.lastSync).toBeGreaterThan(0)
    app.paths.length = 0
    document.dispatchEvent(new Event('visibilitychange'))
    await app.cycle(150)
    expect(app.paths).toEqual(['/read/local-version'])
    app.restart()
    expect((await app.read()).total).toBe(1)
    expect((await app.ledgers())[0].role).toBe('owner')
    await app.cycle(100)
    expect(app.paths).toEqual(['/read/local-version', '/read/local-version'])
    app.server.uid = 'bob'
    await expect(app.read()).rejects.toMatchObject({ name: 'AbortError' })
    await expect(app.edit()).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('删除或退出成功后，旧目录请求、断网与重启均不能让账本重新出现', async () => {
    const visible: ReadLedger[][] = []
    window.addEventListener('beecount:local-clear', event => visible.push((event as CustomEvent).detail))
    let finish!: (response: Response) => void
    const started = new Promise<void>(resolve => {
      vi.stubGlobal('fetch', () => new Promise<Response>(reply => { finish = reply; resolve() }))
    })
    app.changed()
    const stale = app.ledgers()
    await started
    await app.removeLedger('book')
    expect(visible).toEqual([[]])
    finish(Response.json([ledger]))
    await expect(stale).rejects.toMatchObject({ name: 'AbortError' })
    app.connect(false)
    expect(await app.ledgers()).toEqual([])
    await app.removeLedger('book')
    expect(visible).toHaveLength(1)
    app.restart()
    expect(await app.ledgers()).toEqual([])
  })

  it('仅更新账本分类也要通知打开的页面，并在断网重启后保留偏好和原账单', async () => {
    const events: ReadLedger[][] = []
    window.addEventListener('beecount:local-ledgers', event => events.push((event as CustomEvent).detail))
    app.server.preferences = { disabled: ['food'], order: ['bus', 'food'] }
    app.server.revision++
    app.syncNow()
    await app.cycle()
    expect(events).toHaveLength(1)
    expect(events[0][0].category_preferences).toEqual(app.server.preferences)
    app.connect(false)
    app.restart()
    expect((await app.ledgers())[0].category_preferences).toEqual(app.server.preferences)
    expect((await app.read()).items[0].revision).toBe(1)
  })

  it('其他设备修改到账账户、时间和金额后，按原 ID 更新副本，可从新账户、日期或单条到账重新定位整批', async () => {
    const details = { reimbursable: true, fee_mode: 'added' as const, discount_minor: 0, fee_minor: 0 }
    const expenses = ['a', 'b'].map(id => projectTransaction(ledger, 'alice', id, { ...body, financial_details: details }))
    function receipts(account: string, happened_at: string, revision: number) {
      return expenses.map((original, index) => ({
        ...projectTransaction(ledger, 'alice', 'r' + (index + 1), {
          ...body, tx_type: 'income', account_id: account, happened_at, amount: revision + index,
          financial_details: { ...details, reimbursable: false, settlement_kind: 'reimbursement_receipt',
            original_transaction_id: original.id, reimbursement_batch_id: 'batch' },
        }), revision,
      }))
    }
    const group = '&group_reimbursements=true&account_sync_id='
    app.server.items = [...expenses, ...receipts('cash', '2026-01-15T01:02:03Z', ++app.server.revision)]
    app.syncNow()
    await app.cycle()
    expect((await app.read(group + 'cash')).items[0].reimbursement_group).toHaveLength(2)
    const moved = '2026-02-05T10:11:12Z'
    app.server.items = receipts('bank', moved, ++app.server.revision)
    app.syncNow()
    await app.cycle()
    expect((await app.read(group + 'cash')).total).toBe(0)
    expect((await app.read(group + 'bank&date_from=2026-02-01')).items[0].reimbursement_group).toHaveLength(2)
    app.connect(false)
    app.restart()
    const updated = await app.readBatch()
    expect(updated).toHaveLength(2)
    expect(updated).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'r1', account_id: 'bank', amount: 3, happened_at: moved, revision: 3 }),
      expect.objectContaining({ id: 'r2', account_id: 'bank', amount: 4, happened_at: moved, revision: 3 }),
    ]))
  })

  it('版本显示角色变更时，即使首次同步尚不足一秒也要刷新权限', async () => {
    app.server.role = 'viewer'
    document.dispatchEvent(new Event('visibilitychange'))
    await app.cycle(150)
    expect((await app.ledgers())[0].role).toBe('viewer')
    app.connect(false)
    expect((await app.ledgers())[0].role).toBe('viewer')
  })

  it('断网可编辑，重开后仍可读；联网自动重放，500 退避后以原请求重试', async () => {
    app.connect(false)
    expect(app.state.online).toBe(false)
    expect(await app.edit()).toMatchObject({ pending: true })
    expect(app.writes).toHaveLength(0)
    app.restart()
    expect((await app.read()).items[0].amount).toBe(20)
    expect(app.state.operations).toHaveLength(1)
    app.server.writeStatus = 500
    app.connect(true)
    await app.cycle()
    expect(app.state).toMatchObject({ online: true, failed: true, operations: [{ attempted: true }] })
    expect((await app.read()).items[0].amount).toBe(20)
    app.server.writeStatus = 200
    await vi.advanceTimersByTimeAsync(2999)
    expect(app.writes).toHaveLength(1)
    await app.cycle(1)
    expect(app.writes[0].key).toMatch(/^web-tx:/)
    expect(app.writes[1]).toEqual(app.writes[0])
    expect(app.state).toMatchObject({ failed: false, operations: [] })
    expect((await app.read()).items[0]).toMatchObject({ amount: 20, revision: 2 })
  })

  it.each([true, false])('版本冲突保留本机草稿；明确选择后才覆盖或放弃（覆盖 %s）', async overwrite => {
    app.connect(false)
    await app.edit()
    app.server.revision = 2
    app.server.amount = 40
    app.connect(true)
    await app.cycle()
    const conflict = app.state.operations![0]
    expect(conflict).toMatchObject({
      error: 'REVISION_CONFLICT', body: { amount: 20 }, current: { revision: 2, amount: 40 },
    })
    expect((await app.read()).items[0].amount).toBe(40)
    await app.resolve(conflict.id, overwrite ? 2 : undefined)
    await app.cycle()
    expect(app.state.operations).toEqual([])
    expect((await app.read()).items[0].amount).toBe(overwrite ? 20 : 40)
    expect(app.writes).toHaveLength(overwrite ? 2 : 1)
    if (overwrite) {
      expect(app.writes[1].key).not.toBe(app.writes[0].key)
      expect(app.writes[1].body.expected_revision).toBe(2)
    }
  })
})
