import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReadCategory, ReadTransaction } from '@beecount/api-client'
import { defaultFinancialDetails, txDefaults, withDefaultTxCategory, type TxForm } from '../../../packages/web-features/src/forms'
import {
  categoryPickerGroups, ledgerCategoryGroups, moveLedgerCategory, recordingCategories,
} from '../../../packages/web-features/src/lib/categoryHierarchy'
import {
  copyTransactionDraft, nextTransactionDraft, switchTransactionMode, transactionLinks,
} from '../../../packages/web-features/src/lib/transactionEditor'
import { sharedCategoryToReadCategory } from './lib/shared-ledger-mappers'
import { recordingDraft, rememberTxCategory } from './lib/transactionCategory'

const category = (id: string, sort: number, parent?: string): ReadCategory => ({
  id, name: id, kind: 'expense', level: parent ? 2 : 1, sort_order: sort,
  icon: null, icon_type: null, parent_name: null, parent_sync_id: parent, last_change_id: 0,
})
const income: ReadCategory = { ...category('salary', 0), kind: 'income' }
const transfer: ReadCategory = { ...category('transfer', 0), kind: 'transfer' }
const rows = [
  category('food', 1), category('dinner', 2, 'food'), category('tea', 1, 'food'),
  category('travel', 2), category('other', 3), income, transfer,
]
const ids = (rows: ReadCategory[]) => rows.map(r => r.id)

describe('普通记账的本机分类记忆', () => {
  const tea = { ...txDefaults(), category_id: 'tea', category_name: '茶' }
  const open = (form = txDefaults(), choices = rows) => recordingDraft('me', 'daily', form, choices)

  beforeEach(() => {
    const store = new Map<string, string>()
    vi.stubGlobal('window', { localStorage: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => store.set(key, value),
    } })
    rememberTxCategory('me', 'daily', tea, tea.category_id)
  })
  afterEach(() => vi.unstubAllGlobals())

  it('按用户、账本和收支类型区分，切换类型仍保留本次草稿的手选分类', () => {
    const choices = [...rows, { ...income, id: 'bonus', name: '奖金', sort_order: 1 }]
    rememberTxCategory('me', 'trip', { ...tea, category_id: 'travel' }, 'travel')
    rememberTxCategory('me', 'daily', { ...txDefaults(), tx_type: 'income' }, 'bonus')
    expect(recordingDraft('other', 'daily', txDefaults(), choices).category_id).toBe('food')
    expect(recordingDraft('me', 'trip', txDefaults(), choices).category_id).toBe('travel')
    expect(open().category_id).toBe('tea')
    const modes = {}
    const manual = { ...tea, category_id: 'dinner', category_name: '晚餐' }
    const earning = open(switchTransactionMode(manual, 'income', modes), choices)
    expect(earning.category_id).toBe('bonus')
    expect(open(switchTransactionMode(earning, 'expense', modes)).category_id).toBe('dinner')
    // 未保存的切换、修改或取消不影响下次打开。
    expect(open().category_id).toBe('tea')
  })

  it('首次打开和再记一笔可选子分类，保留日期和账户预填，改名后使用当前名称', () => {
    const prefill = { ...txDefaults(), happened_at: '2026-10-09T09:12:10Z', account_id: 'cash' }
    expect(open(prefill, [])).toBe(prefill)
    const updated = rows.map(row => row.id === 'tea' ? { ...row, name: '茶饮' } : row)
    const draft = open(prefill, updated)
    expect(draft).toMatchObject({ category_id: 'tea', category_name: '茶饮', account_id: 'cash', happened_at: prefill.happened_at })
    const saved = { ...draft, amount: '12', category_id: 'travel', category_name: 'travel' }
    rememberTxCategory('me', 'daily', saved, saved.category_id)
    expect(open(nextTransactionDraft(saved))).toMatchObject({ category_id: 'travel', amount: '' })
    expect(open().category_id).toBe('travel')
  })

  it('删除、停用子级或父级、分类类型改变时，按当前账本顺序回退到首个可用分类', () => {
    const filtered = (disabled: string[]) => recordingCategories(rows, { disabled, order: ['other'] })
    expect(open(txDefaults(), filtered(['tea'])).category_id).toBe('other')
    expect(open(nextTransactionDraft(tea), filtered(['food'])).category_id).toBe('other')
    expect(open(txDefaults(), rows.filter(row => row.id !== 'tea')).category_id).toBe('food')
    expect(open(txDefaults(), rows.map(row => row.id === 'tea' ? { ...row, kind: 'income' } : row)).category_id).toBe('food')
    expect(open(txDefaults(), filtered(['food', 'travel', 'other'])).category_id).toBe('')
  })

  it('编辑、复制和分类入口保留原值，转账及关联收款均不改普通记账偏好', () => {
    const copy = copyTransactionDraft({
      id: 'source', ledger_id: 'daily', tx_type: 'expense', amount: 9, category_id: 'travel', category_name: 'travel',
    } as ReadTransaction)!
    const preset = { ...txDefaults(), categoryPreset: true, category_id: 'travel', category_name: 'travel' }
    for (const draft of [copy, preset, { ...preset, categoryPreset: false, editingId: 'edit' }]) {
      expect(open(draft).category_id).toBe('travel')
      rememberTxCategory('me', 'daily', draft, 'travel')
    }
    const excluded: TxForm[] = [
      { ...txDefaults(), tx_type: 'transfer' },
      { ...txDefaults(), financial_details: { ...defaultFinancialDetails, settlement_kind: 'refund' } },
      { ...txDefaults(), financial_details: { ...defaultFinancialDetails, settlement_kind: 'reimbursement_receipt' } },
      { ...txDefaults(), financial_details: { ...defaultFinancialDetails, debt_origin_id: 'debt' } },
    ]
    for (const draft of excluded) rememberTxCategory('me', 'daily', draft, 'other')
    rememberTxCategory('me', 'daily', txDefaults(), null)
    expect(open().category_id).toBe('tea')
    expect(open(nextTransactionDraft(copy)).category_id).toBe('tea')
    expect(open(nextTransactionDraft(preset)).category_id).toBe('tea')
  })

  it('浏览器禁用本地存储时可以继续记账和再记', () => {
    vi.stubGlobal('window', { get localStorage() { throw new Error('denied') } })
    expect(open().category_id).toBe('food')
    rememberTxCategory('me', 'daily', tea, 'tea')
    expect(open(nextTransactionDraft(tea)).category_id).toBe('tea')
  })
})

describe('ledger category preferences', () => {
  it('restores the untouched library, including other ledgers, after filtering and reordering', () => {
    const prefs = { disabled: ['tea', 'deleted'], order: ['travel', 'food'] }
    const a = recordingCategories(rows, prefs)
    const b = recordingCategories(rows)
    expect(ids(a)).toEqual(['travel', 'food', 'dinner', 'other', 'salary', 'transfer'])
    expect(withDefaultTxCategory(txDefaults(), a).category_id).toBe('travel')
    expect(withDefaultTxCategory(txDefaults(), b).category_id).toBe('food')
    expect(b[0].sort_order).toBe(1)
    expect(recordingCategories(rows, { disabled: [], order: [] })).toBe(rows)
    expect(recordingCategories(rows, { disabled: ['food', 'travel', 'other'], order: [] }))
      .toEqual([expect.objectContaining({ id: 'salary' }), transfer])
  })

  it('hides children with a disabled parent and remembers their own visibility and order', () => {
    const order = ['dinner', 'tea']
    const hidden = recordingCategories(rows, { disabled: ['food', 'tea'], order })
    expect(ids(hidden)).toEqual(['travel', 'other', 'salary', 'transfer'])
    const visible = recordingCategories(rows, { disabled: ['tea'], order })
    expect(ids(visible)).toContain('dinner')
    expect(ids(visible)).not.toContain('tea')
    const enabled = categoryPickerGroups(recordingCategories(rows, { disabled: [], order }), 'expense')
    expect(ids(enabled.childrenByParent.food)).toEqual(order)
    const legacy = { ...category('coffee', 4), level: 2, parent_name: 'food' }
    expect(ids(recordingCategories([...rows, legacy], { disabled: ['food'], order }))).not.toContain('coffee')
  })

  it('records only reordered siblings and appends new categories in global order', () => {
    const prefs = { disabled: ['tea'], order: ['travel', 'food'] }
    const groups = ledgerCategoryGroups(rows, 'expense', prefs.order)
    const moved = moveLedgerCategory(prefs, groups.childrenByParent.food, 1, 0)
    expect(moved).toEqual({ disabled: ['tea'], order: ['travel', 'food', 'dinner', 'tea'] })
    expect(moveLedgerCategory(moved, groups.topLevels, 0, -1)).toBe(moved)
    const updated = ledgerCategoryGroups([...rows, category('new', 0)], 'expense', moved.order)
    expect(ids(updated.topLevels)).toEqual(['travel', 'food', 'new', 'other'])
    expect(ids(updated.childrenByParent.food)).toEqual(['dinner', 'tea'])
    expect(ids(groups.childrenByParent.food)).toEqual(['tea', 'dinner'])
  })

  it('changes defaults on a ledger switch while retaining disabled historical references', () => {
    const draft = { ...txDefaults(), category_id: 'dinner', category_name: 'dinner' }
    const choices = recordingCategories(rows, { disabled: ['food'], order: [] })
    expect(withDefaultTxCategory(draft, choices).category_id).toBe('travel')
    const history = { ...draft, editingId: 'old' }
    expect(withDefaultTxCategory(history, choices)).toBe(history)
    expect(transactionLinks(history, [], rows, []).category_id).toBe('dinner')
  })

  it('uses the owner sync IDs for shared ledgers and preserves virtual transfer categories', () => {
    const shared = sharedCategoryToReadCategory({
      sync_id: 'stable', name: 'renamed', kind: 'income', sort_order: 0, level: 1,
      parent_name: null, parent_sync_id: null, icon: null, icon_type: null,
      icon_cloud_file_id: null, icon_cloud_sha256: null,
    })
    expect(recordingCategories([shared, transfer], { disabled: ['stable', 'transfer'], order: [] }))
      .toEqual([transfer])
  })
})
