import { describe, expect, it } from 'vitest'
import { buildCategoryReorderUpdates } from '@beecount/web-features'

describe('buildCategoryReorderUpdates', () => {
  const list = [{ id: 'cat_a' }, { id: 'cat_b' }, { id: 'cat_c' }, { id: 'cat_d' }]

  it('moves an item earlier and reassigns continuous sort_order', () => {
    expect(buildCategoryReorderUpdates(list, 2, 0)).toEqual([
      { id: 'cat_c', sort_order: 0 },
      { id: 'cat_a', sort_order: 1 },
      { id: 'cat_b', sort_order: 2 },
      { id: 'cat_d', sort_order: 3 },
    ])
  })

  it('moves an item later and reassigns continuous sort_order', () => {
    expect(buildCategoryReorderUpdates(list, 0, 2)).toEqual([
      { id: 'cat_b', sort_order: 0 },
      { id: 'cat_c', sort_order: 1 },
      { id: 'cat_a', sort_order: 2 },
      { id: 'cat_d', sort_order: 3 },
    ])
  })

  it('returns empty array when index is unchanged or out of range', () => {
    expect(buildCategoryReorderUpdates(list, 1, 1)).toEqual([])
    expect(buildCategoryReorderUpdates(list, -1, 2)).toEqual([])
    expect(buildCategoryReorderUpdates(list, 0, 4)).toEqual([])
  })
})
