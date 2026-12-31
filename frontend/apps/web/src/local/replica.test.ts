import { IDBFactory, IDBKeyRange } from 'fake-indexeddb'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, type ReadLedger, type TransactionBody, type WorkspaceTransactionPage, type WriteCommitMeta } from '@beecount/api-client'
import { LocalDataView } from './data'
import { Replica } from './db'
import { pullLedger, type Page } from './feed'
import { enqueue, overlay, sendOperation } from './outbox'
import { projectTransaction } from './query'

const uid = 'owner'
const ledger: ReadLedger = {
  ledger_id: 'book', ledger_name: '家庭', currency: 'CNY', role: 'owner',
  transaction_count: 0, income_total: 0, expense_total: 0, balance: 0,
  exported_at: null, updated_at: '2026-01-01T00:00:00Z',
}
const other: ReadLedger = { ...ledger, ledger_id: 'other', ledger_name: '工作' }
const body: TransactionBody = {
  tx_type: 'expense', amount: 12, happened_at: '2026-01-12T00:00:00Z', base_change_id: 7,
}
const original = { ...projectTransaction(ledger, uid, 'expense', body), revision: 5, last_change_id: 7 }
const checkpoint = { cursor: 9, source_change_id: 7 }
const initial: Page = {
  cursor: 15, source_change_id: 12, reset: true, dictionaries_changed: true,
  items: [original], deleted_ids: [], next_after: null,
}
const ack: WriteCommitMeta = {
  ledger_id: 'book', entity_id: 'expense', server_timestamp: '2026-02-01T00:00:00Z',
  base_change_id: 7, new_change_id: 17, idempotency_replayed: false,
}
const connections: Replica[] = []
function open(scope = uid) {
  const replica = new Replica(scope)
  connections.push(replica)
  return replica
}
let db: Replica

beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory())
  vi.stubGlobal('IDBKeyRange', IDBKeyRange)
  db = open()
})
afterEach(() => {
  for (const replica of connections.splice(0)) replica.close()
  vi.unstubAllGlobals()
})

describe('IndexedDB 流水副本', () => {
  it('从单个到账 ID 读取完整批次，用最新账本版本和逐笔修订号，按其他收退款重算待收', async () => {
    const financial = { fee_minor: 0, fee_mode: 'added' as const, discount_minor: 0, reimbursable: true }
    const expenses = ['a', 'b'].map(id => ({ ...original, id, financial_details: financial }))
    function receipt(id: string, origin: string, amount: number, batch: string, revision: number) {
      return { ...projectTransaction(ledger, uid, id, {
        ...body, tx_type: 'income', amount, account_id: 'cash', financial_details: {
          ...financial, reimbursable: false, settlement_kind: batch ? 'reimbursement_receipt' : 'refund',
          reimbursement_batch_id: batch || null, original_transaction_id: origin,
        },
      }), revision }
    }
    const first = receipt('one', 'a', 11, 'group', 4)
    const second = { ...receipt('two', 'b', 9, 'group', 5), account_id: 'card', happened_at: '2026-01-01T00:00:00Z' }
    await db.put('ledgers', [ledger, other])
    await db.apply('book', { ...checkpoint, source_change_id: 200 }, true, [
      first, second, ...expenses, receipt('refund', 'a', 2.01, '', 6),
      receipt('prior', 'a', 4, 'previous', 7), receipt('over', 'b', 13, 'next', 8),
    ], [])
    await db.apply('other', checkpoint, true, [{ ...first, ledger_id: 'other', id: 'foreign' }], [])
    const view = new LocalDataView(db, uid)
    expect(await view.query('/read/ledgers/book/reimbursements/two')).toMatchObject([
      { id: 'one', revision: 4, last_change_id: 200, remaining_minor: 599, settlement_original: { id: 'a' } },
      { id: 'two', revision: 5, last_change_id: 200, remaining_minor: 0, settlement_original: { id: 'b' } },
    ])
    expect(await db.row('book', 'one')).toEqual(first)
  })

  it('旧副本按账户 ID 补全待报销和转账名称，保留历史名称、原始记录和游标', async () => {
    await db.put('ledgers', [ledger])
    await db.put('/read/workspace/accounts?limit=5000', { value: [
      { id: 'bank', name: '工行卡', created_by_user_id: uid },
      { id: 'cash', name: '现金', created_by_user_id: uid },
    ] })
    const pending = projectTransaction(ledger, uid, 'expense', {
      ...body, account_id: 'bank', amount: 8.6,
      financial_details: { fee_minor: 0, fee_mode: 'added', discount_minor: 0, reimbursable: true },
    })
    const transfer = projectTransaction(ledger, uid, 'transfer', {
      ...body, tx_type: 'transfer', from_account_id: 'bank', to_account_id: 'cash',
    })
    await db.apply('book', checkpoint, true, [
      pending, transfer, { ...transfer, id: 'partial', from_account_name: '历史名称', to_account_name: '-' },
    ], [])
    const view = new LocalDataView(db, uid)
    expect(await view.query('/read/ledgers/book/transactions?reimbursement=pending')).toEqual([
      expect.objectContaining({ id: 'expense', account_name: '工行卡' }),
    ])
    const page = await view.query('/read/workspace/transactions?account_name=现金') as WorkspaceTransactionPage
    expect(page.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'transfer', from_account_name: '工行卡', to_account_name: '现金' }),
      expect.objectContaining({ id: 'partial', from_account_name: '历史名称', to_account_name: '现金' }),
    ]))
    expect(await db.row('book', 'expense')).toEqual(pending)
    expect(await db.checkpoint('book')).toEqual(checkpoint)
  })

  it('已带名称的历史转账按本账本字典补入转入类型，不写回原副本或跨账本猜测', async () => {
    const shared: ReadLedger = { ...other, role: 'editor', is_shared: true }
    await db.put('ledgers', [ledger, shared])
    await db.put('/read/workspace/accounts?limit=5000', {
      value: [{ id: 'card', name: '卡', account_type: 'credit_card', created_by_user_id: uid }],
    })
    const transfer = projectTransaction(ledger, uid, 't', { ...body, tx_type: 'transfer',
      from_account_id: 'bank', from_account_name: '转出', to_account_id: 'card', to_account_name: '转入' })
    await db.apply('book', checkpoint, true, [transfer], [])
    await db.apply('other', checkpoint, true, [{ ...transfer, ledger_id: 'other' }], [])
    const view = new LocalDataView(db, uid)
    const page = await view.query('/read/workspace/transactions') as WorkspaceTransactionPage
    expect(page.items.find(item => item.ledger_id === 'book')?.to_account_type).toBe('credit_card')
    expect(page.items.find(item => item.ledger_id === 'other')?.to_account_type).toBeUndefined()
    expect(await db.row('book', 't')).toEqual(transfer)
    const projected = projectTransaction(ledger, uid, 't', { to_account_id: 'other' },
      { ...transfer, to_account_type: 'credit_card' })
    expect(projected.to_account_type).toBeUndefined()
  })

  it('同一账户 ID 按账本归属解析，缺少共享资源时不套用本人的账户', async () => {
    const shared: ReadLedger = { ...other, role: 'editor', is_shared: true }
    await db.put('ledgers', [ledger, shared])
    await db.put('/read/workspace/accounts?ledger_id=book&limit=5000', {
      value: [{ id: 'bank', name: '个人卡', created_by_user_id: uid }],
    })
    await db.apply('book', checkpoint, true, [{ ...original, account_id: 'bank' }], [])
    await db.apply('other', checkpoint, true, [{ ...original, ledger_id: 'other', account_id: 'bank' }], [])
    const view = new LocalDataView(db, uid)
    const read = async () => {
      const page = await view.query('/read/workspace/transactions') as WorkspaceTransactionPage
      return Object.fromEntries(page.items.map(row => [row.ledger_id, row.account_name]))
    }
    expect(await read()).toEqual({ book: '个人卡', other: null })
    await db.put('/ledgers/other/shared-resources', {
      value: { owner_user_id: 'someone', accounts: [{ sync_id: 'bank', name: '公用卡' }] },
    })
    expect(await read()).toEqual({ book: '个人卡', other: '公用卡' })
  })

  it('重开保持游标、流水、账本和队列，其他用户及服务器完全隔离', async () => {
    await db.put('ledgers', [ledger])
    await db.apply('book', checkpoint, true, [original], [])
    const op = await enqueue(db, ledger, null, 'POST', body)
    db.close()
    await expect(db.operations()).rejects.toMatchObject({ name: 'AbortError' })
    const reopened = open()
    expect(await reopened.ledgers()).toEqual([ledger])
    expect(await reopened.row('book', 'expense')).toEqual(original)
    expect(await reopened.checkpoint('book')).toEqual(checkpoint)
    expect(await reopened.operations()).toEqual([op])
    for (const scope of ['another-user', 'another-server:owner']) {
      const isolated = open(scope)
      expect(await isolated.rows('book')).toEqual([])
      expect(await isolated.ledgers()).toBeUndefined()
      expect(await isolated.operations()).toEqual([])
      expect(await isolated.checkpoint('book')).toBeUndefined()
    }
  })

  it('同名流水按账本隔离，重建中遇到异常时回滚删除、新增和游标', async () => {
    await db.apply('book', checkpoint, true, [original], [])
    const second = { ...original, ledger_id: 'other', amount: 99 }
    await db.apply('other', checkpoint, true, [second], [])
    await expect(db.apply('book', { cursor: 20, source_change_id: 20 }, true,
      [{ ...original, id: 'new' }, second], ['expense'])).rejects.toThrow()
    expect(await db.checkpoint('book')).toEqual(checkpoint)
    expect(await db.rows('book')).toEqual([original])
    await db.apply('book', checkpoint, true, [], [])
    expect(await db.rows('book')).toEqual([])
    expect(await db.rows('other')).toEqual([second])
  })

  it('删除账本时立即移除对应账本、汇总和流水，保留其他账本的离线记录和草稿', async () => {
    await db.put('ledgers', [ledger, other])
    await db.apply('book', checkpoint, true, [original], [])
    await db.apply('other', checkpoint, true, [{ ...original, ledger_id: 'other' }], [])
    await enqueue(db, ledger, null, 'POST', body)
    const kept = await enqueue(db, other, null, 'POST', body)
    const aggregate = '/read/workspace/accounts?limit=5000'
    const personal = '/read/workspace/accounts?ledger_id=other'
    const removed = '/ledgers/book/shared-resources'
    await Promise.all([aggregate, personal, removed].map(path => db.put(path, { value: path })))
    expect(await db.removeLedger('book')).toBe(true)
    expect(await db.removeLedger('book')).toBe(false)
    const reopened = open()
    expect(await reopened.ledgers()).toEqual([other])
    expect(await reopened.rows('book')).toEqual([])
    expect(await reopened.checkpoint('book')).toBeUndefined()
    expect(await reopened.checkpoint('other')).toEqual(checkpoint)
    expect(await reopened.rows('other')).toHaveLength(1)
    expect(await reopened.operations()).toEqual([kept])
    expect(await reopened.get(removed)).toBeUndefined()
    expect(await reopened.get(aggregate)).toBeUndefined()
    expect(await reopened.get(personal)).toEqual({ value: personal })
  })

  it('撤权清除所有汇总和流水并只移走被撤权队列，明确退出后清空全部', async () => {
    await db.put('ledgers', [ledger, other])
    await db.apply('book', checkpoint, true, [original], [])
    await enqueue(db, ledger, null, 'POST', body)
    const kept = await enqueue(db, other, null, 'POST', body)
    await db.clear(false, ['book'])
    expect(await db.ledgers()).toBeUndefined()
    expect(await db.rows('book')).toEqual([])
    expect(await db.checkpoint('book')).toBeUndefined()
    expect(await db.operations()).toEqual([kept])
    await db.clear(true)
    expect(await open().operations()).toEqual([])
  })
})

describe('分页同步', () => {
  it('分页中断不会提前清空旧账本，整批写入后才推进两个游标', async () => {
    const stale = { ...original, id: 'stale' }
    await db.apply('book', checkpoint, true, [stale], [])
    const first = { ...initial, next_after: 'page/+=2' }
    const last = { ...initial, reset: false, items: [{ ...original, id: 'second' }] }
    const interrupted = vi.fn().mockResolvedValueOnce(first).mockRejectedValueOnce(new TypeError('offline'))
    await expect(pullLedger(db, 'book', interrupted)).rejects.toThrow('offline')
    expect(await db.checkpoint('book')).toEqual(checkpoint)
    expect(await db.rows('book')).toEqual([stale])
    const observer = open()
    const changed = await pullLedger(db, 'book', async path => {
      const params = new URL(path, 'https://example.com').searchParams
      expect(params.get('since')).toBe('9')
      if (!params.has('after')) return first
      expect(params.get('after')).toBe('page/+=2')
      expect(await observer.rows('book')).toEqual([stale])
      expect(await observer.checkpoint('book')).toEqual(checkpoint)
      return last
    })
    expect(changed).toBe(true)
    expect(await observer.rows('book')).toEqual([original, ...last.items])
    expect(await observer.checkpoint('book')).toEqual({ cursor: 15, source_change_id: 12 })
  })

  it.each([{ cursor: 16 }, { source_change_id: 13 }, { next_after: 'repeat' }])(
    '拒绝分页期间的游标变化或循环 %j', async invalid => {
      const fetch = vi.fn().mockResolvedValueOnce({ ...initial, next_after: 'repeat' })
        .mockResolvedValueOnce({ ...initial, reset: false, ...invalid })
      await expect(pullLedger(db, 'book', fetch)).rejects.toThrow()
      expect(await db.checkpoint('book')).toBeUndefined()
      expect(await db.rows('book')).toEqual([])
    },
  )

  it('增量删除及更新不影响其它行，空增量不触发刷新', async () => {
    await db.apply('book', checkpoint, true, [original, { ...original, id: 'gone' }, { ...original, id: 'keep' }], [])
    const changed = { ...original, amount: 20, revision: 12 }
    await pullLedger(db, 'book', async () => ({ ...initial, reset: false, deleted_ids: ['gone'], items: [changed] }))
    expect(await db.rows('book')).toEqual([changed, { ...original, id: 'keep' }])
    expect(await pullLedger(db, 'book', async () => ({ ...initial, reset: false, items: [] }))).toBe(false)
  })

  it('删除退款后重新全量拉取原单，旧关联与旧退款一并清理', async () => {
    const receipt = projectTransaction(ledger, uid, 'refund', {
      ...body, tx_type: 'income', financial_details: {
        fee_minor: 0, fee_mode: 'added', discount_minor: 0, reimbursable: false,
        settlement_kind: 'refund', original_transaction_id: 'expense',
      },
    })
    await db.apply('book', checkpoint, true, [
      { ...original, settlement_totals: { refund_minor: 1200, reimbursement_minor: 0 } }, receipt,
    ], [])
    const fetch = vi.fn().mockResolvedValueOnce({ ...initial, reset: false, items: [], deleted_ids: ['refund'] })
      .mockResolvedValueOnce(initial)
    await pullLedger(db, 'book', fetch)
    expect(fetch.mock.calls[1][0]).toContain('since=0')
    expect(await db.rows('book')).toEqual([original])
  })
})

describe('离线操作队列', () => {
  it('新增后编辑保留同一个临时 ID，发送前删除直接抵消', async () => {
    const added = (await enqueue(db, ledger, null, 'POST', body))!
    const edited = await enqueue(db, ledger, added.target, 'PATCH', { base_change_id: 7, amount: 33 })
    expect(edited).toMatchObject({ id: added.id, target: added.target, method: 'POST' })
    expect(overlay(ledger, uid, [], await db.operations())).toMatchObject([{ id: added.target, amount: 33 }])
    expect(overlay(other, uid, [], await db.operations())).toEqual([])
    expect(await enqueue(db, ledger, added.target, 'DELETE', { base_change_id: 7 })).toBeNull()
    expect(await db.operations()).toEqual([])
  })

  it('两个页面并发编辑在同一事务队列中合并，删除保留原始版本', async () => {
    await db.apply('book', checkpoint, true, [original], [])
    await Promise.all([
      enqueue(db, ledger, 'expense', 'PATCH', { base_change_id: 7, amount: 30 }, original),
      enqueue(open(), ledger, 'expense', 'PATCH', { base_change_id: 7, note: '修改' }, original),
    ])
    const pending = await db.operations()
    expect(pending).toHaveLength(1)
    expect(pending[0].body).toMatchObject({ expected_revision: 5, amount: 30, note: '修改' })
    expect(overlay(ledger, uid, [original], pending)).toMatchObject([{ amount: 30, note: '修改' }])
    const deletion = await enqueue(db, ledger, 'expense', 'DELETE', { base_change_id: 11 })
    expect(deletion?.body).toEqual({ base_change_id: 11, expected_revision: 5 })
    expect(overlay(ledger, uid, [original], await db.operations())).toEqual([])
    await sendOperation(db, uid, ledger, pending[0].id, async () => ack)
    expect(await db.operations()).toEqual([])
    expect(await db.rows('book')).toEqual([])
    expect(await db.checkpoint('book')).toEqual(checkpoint)
  })

  it('响应丢失后重启，严格重放请求体与幂等键，成功后以服务端 ID 和 revision 替换临时流水', async () => {
    await db.apply('book', checkpoint, true, [], [])
    const op = (await enqueue(db, ledger, null, 'POST', body))!
    const send = vi.fn().mockRejectedValueOnce(new TypeError('connection lost'))
      .mockResolvedValueOnce({ ...ack, idempotency_replayed: true })
    await expect(sendOperation(db, uid, ledger, op.id, send, true)).rejects.toThrow('connection lost')
    db.close()
    const restarted = open()
    expect(await restarted.operations()).toEqual([{ ...op, attempted: true }])
    await expect(enqueue(restarted, ledger, op.target, 'PATCH', body))
      .rejects.toMatchObject({ code: 'PENDING_TRANSACTION' })
    await sendOperation(restarted, uid, ledger, op.id, send)
    expect(send.mock.calls[0]).toEqual(['/write/ledgers/book/transactions', 'POST', op.body, 'web-tx:' + op.id])
    expect(send.mock.calls[1]).toEqual(send.mock.calls[0])
    expect(await restarted.operations()).toEqual([])
    const [saved] = await restarted.rows('book')
    expect(saved).toMatchObject({ id: 'expense', amount: 12, revision: 17, last_change_id: 17 })
    const patch = await enqueue(restarted, ledger, 'expense', 'PATCH', { base_change_id: 17, amount: 40 }, saved)
    expect(patch?.body.expected_revision).toBe(17)
  })

  it.each([{ entity_id: null }, { ledger_id: 'other' }, { new_change_id: 12.5 }])(
    '无效新增回执 %j 不能丢弃队列或写入流水', async invalid => {
      await db.apply('book', checkpoint, true, [], [])
      const op = (await enqueue(db, ledger, null, 'POST', body))!
      await expect(sendOperation(db, uid, ledger, op.id, async () => ({ ...ack, ...invalid })))
        .rejects.toThrow(TypeError)
      expect(await db.operations()).toEqual([{ ...op, attempted: true }])
      expect(await db.rows('book')).toEqual([])
      expect(await db.checkpoint('book')).toEqual(checkpoint)
    },
  )

  it.each([401, 408, 425, 429, 500, 503])('临时状态 %i 保留队列和原始请求', async status => {
    const op = (await enqueue(db, ledger, null, 'POST', body))!
    const error = new ApiError('later', { status })
    await expect(sendOperation(db, uid, ledger, op.id, async () => { throw error }, true)).rejects.toBe(error)
    expect(await db.operations()).toEqual([{ ...op, attempted: true }])
  })

  it('版本冲突保留草稿并停止自动重放，不覆盖服务器当前值', async () => {
    const op = (await enqueue(db, ledger, 'expense', 'PATCH', { base_change_id: 7, amount: 30 }, original))!
    const send = vi.fn().mockRejectedValue(new ApiError('conflict', { status: 409, code: 'REVISION_CONFLICT' }))
    await sendOperation(db, uid, ledger, op.id, send, true)
    const pending = await open().operations()
    expect(pending).toMatchObject([{ id: op.id, attempted: true, error: 'REVISION_CONFLICT', body: { amount: 30 } }])
    const server = { ...original, amount: 55, revision: 10 }
    expect(overlay(ledger, uid, [server], pending)).toEqual([server])
    await sendOperation(db, uid, ledger, op.id, send)
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('账本撤权后，迟到的写入成功响应不能恢复本地流水', async () => {
    const op = (await enqueue(db, ledger, null, 'POST', body))!
    await sendOperation(db, uid, ledger, op.id, async () => {
      await open().clear(false, ['book'])
      return ack
    })
    expect(await db.rows('book')).toEqual([])
    expect(await db.operations()).toEqual([])
  })
})

describe('延迟写入响应', () => {
  it.each([true, false])('同步已拉到更新版本时，仅移出旧队列，不回退流水或复活已删记录 (%s)', async present => {
    await db.apply('book', checkpoint, true, [original], [])
    const op = (await enqueue(db, ledger, 'expense', 'PATCH', { base_change_id: 7, amount: 30 }, original))!
    const newer = present ? [{ ...original, amount: 90, revision: 22, last_change_id: 22 }] : []
    await sendOperation(db, uid, ledger, op.id, async () => {
      await open().apply('book', { cursor: 22, source_change_id: 22 }, true, newer, [])
      return ack
    })
    expect(await db.rows('book')).toEqual(newer)
    expect(await db.operations()).toEqual([])
  })
})
