import { describe, expect, it } from 'vitest'
import { categoryDefaults } from '../../../packages/web-features/src/forms'
import {
  EXPENSE_ICON_GROUPS, INCOME_ICON_GROUPS, searchCategoryIcons, suggestedCategoryIcon,
} from '../../../packages/web-features/src/lib/categoryIconGroups'
import {
  MATERIAL_SYMBOLS_SUBSET, categoryDisplayIcon, categoryIconForSave, resolveMaterialIconName,
} from '../../../packages/web-features/src/lib/categoryIconMap'

const expenses = [
  '三餐', '零食', '食材', '学习', '文具', '日用品',
  '衣服', '美妆', '家具', '电器数码', '交通', '快递费',
  '住房', '水电煤', '话费网费', '医疗', '保险', '娱乐',
  '付费会员', '请客送礼', '转账', '意外', '烂账', '工作',
  '宠物', '股票基金', '发红包', '厨房', '其它', '0',
  '中介费', '人工费', '全屋定制', '卫浴', '地板瓷砖', '家电',
  '工具', '平账', '房款', '捐赠慈善', '插座', '灯具',
  '税费', '窗帘', '线路改造', '装饰物品', '辅助材料', '门窗',
]

describe('分类图标', () => {
  it('常用支出和装修分类可按名称找到对应图标，默认预览和新建保存一致', () => {
    const symbols = new Set<string>()
    for (const name of expenses) {
      const key = suggestedCategoryIcon(name)
      expect(key, name).toBeTruthy()
      expect(searchCategoryIcons('expense', name).map(item => item.key)).toContain(key)
      expect(categoryIconForSave({ ...categoryDefaults(), name })).toBe(key)
      for (const stored of [null, '', 'category', 'unknown_icon']) {
        expect(categoryDisplayIcon(stored, name)).toBe(key)
      }
      symbols.add(resolveMaterialIconName('category', name))
    }
    expect(symbols).not.toContain('category')
    expect(symbols.size).toBe(expenses.length)
  })

  it('兼容繁体与英文键，展示时仅完整名称匹配', () => {
    expect(searchCategoryIcons('expense', ' 窗簾 ')).toEqual(searchCategoryIcons('expense', 'CURTAINS'))
    expect(suggestedCategoryIcon(' 地板瓷磚 ')).toBe('grid_view')
    expect(suggestedCategoryIcon('家电')).toBe('kitchen')
    expect(suggestedCategoryIcon('电器数码')).toBe('devices')
    expect(suggestedCategoryIcon('家电维修')).toBeUndefined()
    expect(resolveMaterialIconName(null, '家电维修')).toBe('category')
    expect(searchCategoryIcons('income', '窗帘').map(item => item.key)).toEqual(['curtains'])
  })

  it('两类共用完整图标库，按收支习惯排序，能按名称找到新增图标', () => {
    const keys = (groups: typeof EXPENSE_ICON_GROUPS) =>
      new Set(groups.flatMap(group => group.icons.map(item => item.key)))
    const expenses = keys(EXPENSE_ICON_GROUPS)
    expect(keys(INCOME_ICON_GROUPS)).toEqual(expenses)
    expect(EXPENSE_ICON_GROUPS[0].labelKey).toBe('categories.iconGroup.dining')
    expect(INCOME_ICON_GROUPS[0].labelKey).toBe('categories.iconGroup.workIncome')
    expect(new Set(Array.from(expenses, key => resolveMaterialIconName(key))).size).toBeGreaterThanOrEqual(300)
    for (const kind of ['expense', 'income']) {
      for (const [name, key] of [
        ['行李箱', 'luggage'], ['充电桩', 'ev_station'], ['婴儿车', 'stroller'],
        ['电视', 'tv'], ['鸡蛋', 'egg'], ['体重秤', 'monitor_weight'], ['工资', 'work'],
      ]) {
        expect(searchCategoryIcons(kind, name).map(item => item.key), name).toContain(key)
      }
    }
  })

  it('保留主动选择、已有图标键和自定义图片', () => {
    const draft = { ...categoryDefaults(), name: '窗帘' }
    for (const icon of ['circle', 'star', 'money']) {
      expect(categoryDisplayIcon(icon, draft.name)).toBe(icon)
      expect(categoryIconForSave({ ...draft, icon })).toBe(icon)
    }
    for (const icon of ['category', 'future_icon', 'star']) {
      expect(categoryIconForSave({ ...draft, editingId: '1', icon })).toBe(icon)
    }
    expect(categoryIconForSave({ ...draft, icon_type: 'custom' })).toBeNull()
    expect(categoryIconForSave({ ...draft, icon_type: 'custom', icon: '/icon.png' })).toBe('/icon.png')
    expect(categoryIconForSave({ ...draft, icon_type: 'community' })).toBeNull()
    expect(categoryIconForSave({ ...draft, name: '未匹配' })).toBeNull()
  })

  it('每种收支类型的选择项不重复，旧版本图标都有对应字体名', () => {
    for (const groups of [EXPENSE_ICON_GROUPS, INCOME_ICON_GROUPS]) {
      const keys = groups.flatMap(group => group.icons.map(item => item.key))
      expect(new Set(keys).size).toBe(keys.length)
      for (const key of keys) {
        const symbol = resolveMaterialIconName(key)
        if (key !== 'category') expect(symbol, key).not.toBe('category')
        expect(MATERIAL_SYMBOLS_SUBSET).toContain(symbol)
      }
    }
    for (const legacy of [
      'subway', 'directions_transit', 'groups', 'network_cell', 'devices_other',
      'card_travel', 'hotel', 'child_friendly', 'alt_route', 'apple', 'candy', 'chocolate', 'juice',
    ]) {
      expect(resolveMaterialIconName(legacy)).not.toBe('category')
    }
    expect(resolveMaterialIconName('part_time')).toBe('schedule')
    expect(resolveMaterialIconName('money')).toBe('attach_money')
  })
})
