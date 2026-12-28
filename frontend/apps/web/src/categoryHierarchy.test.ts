import { describe, expect, it } from 'vitest'
import type { WorkspaceCategory } from '@beecount/api-client'
import { defaultFinancialDetails, txDefaults, withDefaultTxCategory, type TxForm } from '../../../packages/web-features/src/forms'
import { categoryIsChild, categoryParent, groupCategories } from '../../../packages/web-features/src/lib/categoryHierarchy'

const category = (id: string, name: string, extra: Partial<WorkspaceCategory> = {}): WorkspaceCategory => ({
  id, name, kind: 'expense', level: 1, sort_order: 0, icon: null, icon_type: null,
  parent_name: null, parent_sync_id: null, last_change_id: 0, tx_count: 0,
  ledger_id: null, ledger_name: null, created_by_user_id: null, created_by_email: null, ...extra,
})

describe('new transaction category', () => {
  const food = category('food', '餐饮', { sort_order: 1 })
  const dinner = category('dinner', '晚餐', { level: 2, parent_sync_id: food.id })
  const bus = category('bus', '交通', { sort_order: 2 })
  const salary = category('salary', '工资', { kind: 'income' })
  const rows = [salary, dinner, bus, food]

  it('selects the first visible parent in picker order when categories arrive', () => {
    const draft = { ...txDefaults(), note: '午餐', amount: '50' }
    expect(withDefaultTxCategory(draft, [])).toBe(draft)
    expect(withDefaultTxCategory(draft, rows)).toEqual({
      ...draft, category_id: 'food', category_name: '餐饮', category_kind: 'expense',
    })
    expect(withDefaultTxCategory(txDefaults(), [
      category('b', 'B'), category('blank', '  '), category('a', 'A'),
    ]).category_id).toBe('a')
  })

  it('uses the correct category after a type or ledger change', () => {
    const initial = withDefaultTxCategory(txDefaults(), rows)
    expect(withDefaultTxCategory({ ...initial, tx_type: 'income' }, rows)).toMatchObject({
      category_id: 'salary', category_name: '工资', category_kind: 'income',
    })
    expect(withDefaultTxCategory(initial, [bus]).category_id).toBe('bus')
    expect(withDefaultTxCategory(initial, [salary])).toMatchObject({ category_id: '', category_name: '' })
  })

  it('keeps a selected child or a prefilled name and resets on the next entry', () => {
    const child = { ...txDefaults(), category_id: dinner.id, category_name: dinner.name }
    const prefilled = { ...txDefaults(), category_name: bus.name }
    expect(withDefaultTxCategory(child, rows)).toBe(child)
    expect(withDefaultTxCategory(prefilled, rows)).toBe(prefilled)
    expect(withDefaultTxCategory(txDefaults(), rows).category_id).toBe(food.id)
  })

  it('skips edits, transfers and linked receipts', () => {
    const drafts: TxForm[] = [
      { ...txDefaults(), editingId: 'existing' },
      { ...txDefaults(), tx_type: 'transfer' },
      { ...txDefaults(), tx_type: 'income', financial_details: { ...defaultFinancialDetails, settlement_kind: 'refund' } },
      { ...txDefaults(), tx_type: 'income', financial_details: { ...defaultFinancialDetails, settlement_kind: 'reimbursement_receipt' } },
    ]
    for (const draft of drafts) expect(withDefaultTxCategory(draft, rows)).toBe(draft)
  })
})

describe('category parent identity', () => {
  it('keeps renamed children grouped by ID with a stale display name', () => {
    const parent = category('parent', '伙食')
    const child = category('child', '早餐', { level: 2, parent_name: '餐饮', parent_sync_id: 'parent' })
    expect(groupCategories([parent, child])).toEqual({ topLevels: [parent], childrenByParent: { parent: [child] } })
    expect(categoryParent(child, [parent, child])).toBe(parent)
    expect(categoryIsChild(child, parent)).toBe(true)
  })

  it('uses same-kind unique names only for legacy rows without an ID', () => {
    const parent = category('expense', '餐饮')
    const income = category('income', '餐饮', { kind: 'income' })
    const child = category('child', '早餐', { level: 2, parent_name: '餐饮' })
    expect(categoryParent(child, [parent, income, child])).toBe(parent)
    expect(categoryIsChild(child, income)).toBe(false)
  })

  it('does not reattach a missing ID to a different same-name parent', () => {
    const parent = category('replacement', '餐饮')
    const orphan = category('orphan', '早餐', { level: 2, parent_name: '餐饮', parent_sync_id: 'deleted' })
    expect(categoryParent(orphan, [parent, orphan])).toBeUndefined()
    expect(categoryIsChild(orphan, parent)).toBe(false)
    expect(groupCategories([parent, orphan]).topLevels).toEqual([parent, orphan])
  })

  it('keeps ambiguous legacy and unresolved categories visible', () => {
    const parents = [category('a', '餐饮'), category('b', '餐饮')]
    const orphan = category('child', '早餐', { level: 2, parent_name: '餐饮' })
    expect(categoryParent(orphan, [...parents, orphan])).toBeUndefined()
    expect(groupCategories([...parents, orphan]).topLevels).toHaveLength(3)
  })

  it('does not accept self, cross-kind or nested parents', () => {
    const child = category('child', '早餐', { level: 2, parent_sync_id: 'parent' })
    for (const parent of [category('parent', '收入', { kind: 'income' }), category('parent', '二级', { level: 2 })]) {
      expect(categoryParent(child, [parent, child])).toBeUndefined()
    }
    expect(categoryParent({ ...child, parent_sync_id: 'child' }, [child])).toBeUndefined()
  })
})
