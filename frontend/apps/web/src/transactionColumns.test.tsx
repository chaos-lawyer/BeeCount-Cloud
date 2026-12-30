import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ReadCategory } from '@beecount/api-client'
import { LocaleProvider } from '@beecount/ui'
import { TransactionAccountGrid, TransactionCategoryGrid } from '../../../packages/web-features/src/components/TransactionChoices'
import * as preferences from '../../../packages/web-features/src/lib/recordingPreferences'
import { dictionaries } from './i18n'

const rows: ReadCategory[] = Array.from({ length: 11 }, (_, i) => ({
  id: String(i), name: '分类' + i, kind: 'expense', level: 1, sort_order: i,
  parent_name: null, icon: null, icon_type: null, last_change_id: 1,
}))

function render() {
  return renderToStaticMarkup(
    <LocaleProvider dictionaries={dictionaries}>
      <TransactionCategoryGrid rows={rows} kind="expense" id="9" name="分类9" loading={false} onSelect={() => {}} />
      <TransactionAccountGrid label="Accounts" rows={[]} name="" optional disabled={false} onSelect={() => {}} />
    </LocaleProvider>,
  )
}

describe('交易弹窗每行数量', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('默认每行四个分类，账户保持自动排列', () => {
    const html = render()
    expect(html).toMatch(/<option value="4"[^>]* selected="">4 per row<\/option>/)
    expect(html).toMatch(/<option value="0"[^>]* selected="">Auto layout<\/option>/)
    expect(html.match(/--cols:4/g)).toHaveLength(3)
    expect(html).not.toContain('style="grid-template-columns:')
  })

  it('根据各自的选项校验偏好，拒绝损坏的列数', () => {
    const { recordingColumns } = preferences
    for (const raw of [null, undefined, '', '-1', '2.5', '8', 'NaN', '1e4']) {
      expect(recordingColumns('category', raw)).toBe(4)
      expect(recordingColumns('account', raw)).toBe(0)
    }
    expect(recordingColumns('category', '0')).toBe(4)
    expect(recordingColumns('category', '2')).toBe(4)
    expect(recordingColumns('account', '5')).toBe(0)
    for (const n of [3, 4, 5, 6]) expect(recordingColumns('category', String(n))).toBe(n)
    for (const n of [1, 2, 3, 4]) expect(recordingColumns('account', String(n))).toBe(n)
  })

  it('搜索后恢复网格的首帧就能定位到父行下方选中的子分类', () => {
    vi.spyOn(preferences, 'useRecordingColumns').mockReturnValue([5, vi.fn()])
    const child = { ...rows[0], id: 'child', name: '早餐', level: 2, parent_sync_id: '6' }
    const html = renderToStaticMarkup(
      <LocaleProvider dictionaries={dictionaries}>
        <TransactionCategoryGrid rows={[...rows, child]} kind="expense" id={child.id}
          name={child.name} loading={false} onSelect={() => {}} />
      </LocaleProvider>,
    )
    const grids = html.split('--cols:5').slice(1)
    expect(grids).toHaveLength(4)
    expect(grids[1]).toContain('aria-expanded="true"')
    expect(grids[2]).toContain('aria-pressed="true"')
    expect(grids[2]).toContain('title="早餐"')
    expect(grids[3]).toContain('title="分类10"')
  })

  it.each([3, 4, 5, 6])('分类按 %i 列分行，保持选中项及独立的两列账户', columns => {
    vi.spyOn(preferences, 'useRecordingColumns').mockImplementation(grid =>
      [grid === 'category' ? columns : 2, vi.fn()] as const)
    const html = render()
    expect(html.split('--cols:' + columns).slice(1).map(row => row.match(/title="分类\d+"/g)?.length))
      .toEqual(Array.from({length: Math.ceil(rows.length / columns)}, (_, i) => Math.min(columns, rows.length - i * columns)))
    expect(html.match(/<button[^>]+aria-pressed="true"[^>]*>[\s\S]*?<\/button>/)?.[0]).toContain('title="分类9"')
    expect(html).toContain('grid-template-columns:repeat(2, minmax(0, 1fr))')
  })
})
