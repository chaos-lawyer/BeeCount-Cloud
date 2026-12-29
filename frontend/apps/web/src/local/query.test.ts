import { describe, expect, it } from 'vitest'
import type {
  FinancialDetails, ReadLedger, TxPayload, WorkspaceCategory, WorkspaceTransaction,
} from '@beecount/api-client'
import { projectTransaction, queryTransactions } from './query'

const ledger: ReadLedger = {
  ledger_id: 'book', ledger_name: '家庭', currency: 'CNY', month_start_day: 15,
  role: 'owner', transaction_count: 0, income_total: 0, expense_total: 0, balance: 0,
  exported_at: null, updated_at: '2026-01-01T00:00:00Z',
}
const root: WorkspaceCategory = {
  id: 'root', name: '餐饮', kind: 'expense', level: 1, parent_name: null,
  ledger_id: null, ledger_name: null, created_by_user_id: 'owner', created_by_email: null,
  last_change_id: 1, sort_order: 0, icon: null, icon_type: null,
}
const categories: WorkspaceCategory[] = [
  root, { ...root, id: 'child', name: '午饭', level: 2, parent_name: root.name },
  { ...root, id: 'other', name: '交通' },
]
const defaults: FinancialDetails = { fee_minor: 0, fee_mode: 'added', discount_minor: 0, reimbursable: false }
function tx(id: string, payload: Partial<TxPayload> = {}) {
  return projectTransaction(ledger, 'owner', id, {
    happened_at: '2026-01-01T00:00:00Z', tx_type: 'expense', amount: 12, ...payload,
  })
}
function page(rows: WorkspaceTransaction[], query: string) {
  return queryTransactions(rows, new URLSearchParams(query), categories)
}
function ids(rows: WorkspaceTransaction[], query: string) {
  return page(rows, query).items.map(row => row.id)
}

describe('离线流水投影', () => {
  it('不重复应用优惠，编辑时保留版本和历史汇率，允许明确清空字段', () => {
    const original = {
      ...tx('a', {
        note: '买菜', account_id: 'cash', amount: 10, currency_code: 'usd', native_amount: 70,
        tags: [' 水果 ', '零食', '水果'], tag_ids: ['red', 'red'], attachments: [{ fileName: 'a.png' }],
        financial_details: { ...defaults, discount_minor: 300 },
      }),
      revision: 5, last_change_id: 15, last_edited_by_display_name: '原作者',
    }
    expect(original).toMatchObject({ amount: 10, tags: '水果,零食', tag_ids: ['red'], currency_code: 'USD' })
    const edit = projectTransaction(ledger, 'editor', 'a', { amount: 5, note: null, attachments: null }, original)
    expect(edit).toMatchObject({
      created_by_user_id: 'owner', last_edited_by_user_id: 'editor', last_edited_by_display_name: null,
      amount: 5, native_amount: 35, tags_list: ['水果', '零食'], note: null, account_id: 'cash',
      attachments: null, revision: 5, last_change_id: 15,
    })
    const cleared = projectTransaction(ledger, 'editor', 'a', { tags: null, native_amount: 38 }, edit)
    expect(cleared).toMatchObject({ tags: null, tags_list: [], tag_ids: [], native_amount: 38 })
    expect(original.note).toBe('买菜')
  })

  it('转账与普通收支切换后清空无关账户', () => {
    const transfer = projectTransaction(ledger, 'owner', 't', {
      tx_type: 'transfer', from_account_id: 'bank', to_account_id: 'wallet',
    }, tx('t', { account_id: 'card', account_name: '卡' }))
    expect(transfer).toMatchObject({ account_id: null, account_name: null, from_account_id: 'bank' })
    expect(projectTransaction(ledger, 'owner', 't', { tx_type: 'income' }, transfer))
      .toMatchObject({ from_account_id: null, to_account_id: null })
  })
})

describe('本地查询与服务端筛选口径', () => {
  it('时间左闭右开，金额按原币，精确 ID 和跨转账账户搜索可组合', () => {
    const payload: Partial<TxPayload> = {
      tx_type: 'transfer', from_account_id: 'bank', from_account_name: 'Bank',
      to_account_id: 'wallet', to_account_name: '钱包', amount: 12, native_amount: 84,
      tags: 'Travel, 公务', tag_ids: ['business'],
    }
    const rows = [
      tx('first', payload), tx('end', { ...payload, happened_at: '2026-01-02T00:00:00Z' }),
      tx('prior', { ...payload, happened_at: '2025-12-31T23:59:59Z' }),
      tx('different', { ...payload, tag_ids: ['business-trip'] }),
    ]
    expect(ids(rows, 'tx_type=transfer&date_from=2026-01-01&date_to=2026-01-02&amount_min=12&amount_max=12' +
      '&q=traVEL&account_name=BAN&account_sync_id=wallet&tag_sync_id=business')).toEqual(['first'])
    expect(ids(rows, 'tx_sync_id=end&account_sync_id=bank&q=钱包')).toEqual(['end'])
    expect(ids(rows, 'ledger_id=another')).toEqual([])
    expect(ids(rows, 'start_at=2026-01-02&end_at=2026-01-02&q=tR_v%25l')).toEqual(['end'])
    expect(ids(rows, 'q=Tr.vel%25')).toEqual([])
  })

  it('展开子类，旧数据仅缺失 ID 时按名称与类型匹配，拆分取代主分类', () => {
    const rows = [
      tx('root', { category_id: 'root' }),
      tx('child', { category_id: 'child' }),
      tx('legacy', { category_name: '午饭' }),
      tx('renamed', { category_id: 'other', category_name: '午饭' }),
      tx('wrong-kind', { tx_type: 'income', category_name: '午饭' }),
      tx('split', { category_id: 'other', financial_details: {
        ...defaults, splits: [{ category_id: 'child', category_name: '午饭', amount_minor: 1200 }],
      } }),
    ]
    expect(ids(rows, 'category_sync_id=root')).toEqual(['split', 'root', 'legacy', 'child'])
    expect(ids(rows, 'category_sync_id=root&direct_only=true')).toEqual(['root'])
    expect(ids(rows, 'category_sync_id=root&include_children=0')).toEqual(['root'])
    expect(ids(rows, 'category_sync_id=other')).toEqual(['renamed'])
  })

  it('按时间、索引、账本、ID 确定分页顺序且不修改快照', () => {
    const rows = [tx('x'), tx('z'), { ...tx('a'), tx_index: 1 }, { ...tx('y'), ledger_id: 'z' }]
    expect(ids(rows, '')).toEqual(['a', 'z', 'x', 'y'])
    expect(page(rows, 'limit=1&offset=1')).toMatchObject({ total: 4, limit: 1, offset: 1, items: [{ id: 'z' }] })
    expect(rows.map(row => row.id)).toEqual(['x', 'z', 'a', 'y'])
  })

  it('未分类按自然月，未附图信用卡按账本周期，使用审核时区', () => {
    const rows = [
      tx('old', { account_id: 'card', happened_at: '2025-12-14T15:59:59Z' }),
      tx('current', { account_id: 'card', happened_at: '2025-12-14T16:00:00Z' }),
      tx('attached', { account_id: 'card', attachments: [{ fileName: 'a.png' }], category_id: 'root' }),
      tx('cash', { account_id: 'cash', happened_at: '2025-12-31T16:00:00Z' }),
      tx('transfer', { tx_type: 'transfer' }),
    ]
    const review = (view: string) => queryTransactions(rows,
      new URLSearchParams({ review: view, review_offset: '480' }), categories, {
        now: new Date('2026-01-04T00:00:00Z'), ledger,
        accounts: [{ id: 'card', name: '信用卡', account_type: 'credit_card', currency: 'CNY',
          initial_balance: null, last_change_id: 1 }],
      }).items.map(row => row.id)
    expect(review('unclassified')).toEqual(['cash'])
    expect(review('unattached_card')).toEqual(['current'])
  })

  function receipt(id: string, origin: string, batch?: string) {
    return tx(id, {
      tx_type: 'income', account_id: 'card', financial_details: {
        ...defaults, original_transaction_id: origin, settlement_kind: 'reimbursement_receipt',
        reimbursement_batch_id: batch,
      },
    })
  }

  it('先筛选再分组，按显示行分页，显式批次不能跨币种合并', () => {
    const rows = [receipt('b', 'x', 'batch'), receipt('c', 'y', 'batch'),
      { ...receipt('a', 'z', 'batch'), currency_code: 'USD' }]
    expect(page(rows, 'group_reimbursements=true&limit=1')).toMatchObject({
      total: 2, items: [{ id: 'c', amount: 12, reimbursement_group: [{ id: 'c' }, { id: 'b' }] }],
    })
    expect(ids(rows, 'group_reimbursements=true&offset=1')).toEqual(['a'])
    expect(page(rows, 'tx_sync_id=b&group_reimbursements=1').items[0].reimbursement_group).toBeNull()
    expect(rows[1].reimbursement_group).toBeNull()
  })

  it('旧报销按同秒同收款账户推断分组，同一原单重复出现时整组拆开', () => {
    function legacy(id: string, origin: string) {
      const row = receipt(id, origin)
      return { ...row, financial_details: { ...row.financial_details!, reimbursement_batch_id: null } }
    }
    const rows = [legacy('a', 'a1'), legacy('b', 'b1')]
    expect(ids(rows, 'group_reimbursements=true')).toEqual(['b'])
    expect(ids([...rows, legacy('c', 'a1')], 'group_reimbursements=true')).toEqual(['c', 'b', 'a'])
  })

  it('报销审核包含跨期退款，撤销到账后重算待报销', () => {
    const original = tx('expense', { amount: 15, financial_details: { ...defaults, reimbursable: true } })
    const refund = tx('refund', { tx_type: 'income', amount: 3, happened_at: '2026-02-01T00:00:00Z',
      financial_details: { ...defaults, original_transaction_id: original.id, settlement_kind: 'refund' } })
    const rows = [original, refund, receipt('receipt', original.id)]
    expect(ids(rows, 'review=pending&date_to=2026-01-02')).toEqual([])
    const settled = page(rows, 'reimbursement=closed').items[0]
    expect(settled.settlement_totals).toEqual({ refund_minor: 300, reimbursement_minor: 1200 })
    expect(ids([settled], 'review=pending')).toEqual(['expense'])
    expect(page(rows, 'reimbursement=receipts').items[0]).toMatchObject({
      exclude_from_budget: true, exclude_from_stats: true, settlement_original: { id: 'expense' },
    })
  })
})
