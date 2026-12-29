import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

import type { WorkspaceCategory } from '@beecount/api-client'
import { LocaleProvider } from '@beecount/ui'
import { CategoriesPanel, categoryDefaults, TagsPanel, tagDefaults } from '@beecount/web-features'

import { dictionaries } from './i18n'

describe('资源卡片', () => {
  const handlers = {
    onEdit: vi.fn(), onDelete: vi.fn(), onSave: () => true, onFormChange: vi.fn(), onReset: vi.fn(),
  }

  it('分类页展示父子合计，详情、编辑等操作与展开按钮分离', () => {
    const parent: WorkspaceCategory = {
      id: 'parent', name: 'Meals', kind: 'expense', level: 1, sort_order: 1, icon: null,
      icon_type: null, parent_name: null, last_change_id: 1, ledger_id: null, ledger_name: null,
      created_by_user_id: null, created_by_email: null,
    }
    const child = { ...parent, id: 'child', level: 2, parent_sync_id: parent.id, name: 'Lunch' }
    const html = renderToStaticMarkup(
      <LocaleProvider dictionaries={dictionaries}>
        <CategoriesPanel {...handlers} form={categoryDefaults()} rows={[parent, child]}
          txCountById={{ parent: 2, child: 5 }} onRowClick={vi.fn()} canManage />
      </LocaleProvider>,
    )
    expect(html).toContain('title="Meals"')
    expect(html).not.toContain('title="Lunch"')
    expect(html).toMatch(/aria-expanded="false"[^>]*>.*?>7 [^<]*<\/span>.*?<\/button>.*?aria-haspopup="menu"/)
  })

  it('隐藏标签统计时保留笔数，不展示收支金额和占比', () => {
    const render = (hideAmounts: boolean, canManage: boolean) => renderToStaticMarkup(
      <LocaleProvider dictionaries={dictionaries}>
        <TagsPanel {...handlers} form={tagDefaults()} hideAmounts={hideAmounts} canManage={canManage}
          rows={[{ id: 'work', name: 'Office', color: '#65acac', last_change_id: 1 }]}
          statsById={{ work: { count: 4, expense: 45.67, income: 81.21 } }} onClickTag={vi.fn()} />
      </LocaleProvider>,
    )
    const visible = render(false, true)
    expect(visible).toContain('45.67')
    expect(visible).toContain('81.21')
    expect(visible).toContain('aria-haspopup="menu"')
    const hidden = render(true, false)
    expect(hidden).toContain('>4</span>')
    expect(hidden).toContain('••••••')
    expect(hidden).not.toMatch(/45\.67|81\.21|width:[^"]*%|aria-haspopup="menu"/)
  })
})
