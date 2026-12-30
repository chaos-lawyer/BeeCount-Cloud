import { describe, expect, it } from 'vitest'
import type { ReadCategory } from '@beecount/api-client'
import { txDefaults, withDefaultTxCategory } from '../../../packages/web-features/src/forms'
import {
  categoryPickerGroups, ledgerCategoryGroups, moveLedgerCategory, recordingCategories,
} from '../../../packages/web-features/src/lib/categoryHierarchy'
import { transactionLinks } from '../../../packages/web-features/src/lib/transactionEditor'
import { sharedCategoryToReadCategory } from './lib/shared-ledger-mappers'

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
