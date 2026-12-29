import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { LocaleProvider } from '@beecount/ui'
import { BudgetsPanel, budgetDefaults } from '@beecount/web-features'
import { dictionaries } from './i18n'

function renderBudget(hideAmounts: boolean) {
  const monthly = { period: 'monthly', start_day: 1, enabled: true, last_change_id: 1 }
  return renderToStaticMarkup(
    <LocaleProvider dictionaries={dictionaries}>
      <BudgetsPanel
        hideAmounts={hideAmounts}
        budgets={[
          { ...monthly, id: 'main', type: 'total', amount: 800 },
          { ...monthly, id: 'food', type: 'category', category_name: 'Lunch', amount: 150 },
        ]}
        categories={[]}
        usageById={{ main: { used: 200 }, food: { used: 101.25 } }}
        totalSummary={{ daysRemaining: 8, dailyAvailable: 66.50, reserved: 68, disposable: 532 }}
        suggestions={[{ id: 'transport', name: 'Transit', amount: 52.75 }]}
        currency="USD" canManage form={budgetDefaults()}
        onSubmit={vi.fn()} onFormChange={vi.fn()} onDelete={vi.fn()} onSuggest={vi.fn()}
      />
    </LocaleProvider>,
  )
}

describe('预算页金额和图标', () => {
  it('隐藏总额、分类、日均、预留、建议和进度数据，仍保留名称与天数', () => {
    const shown = renderBudget(false)
    const masked = renderBudget(true)
    for (const amount of ['800.00', '200.00', '600.00', '150.00', '101.25', '48.75', '66.50', '68.00', '532.00', '52.75']) {
      expect(shown).toContain(amount)
      expect(masked).not.toContain(amount)
    }
    expect(shown).toContain('width:25%')
    expect(masked).not.toMatch(/width:[^"]*%|>\d+%/)
    expect(masked).toContain('••••••')
    expect(masked).toContain('Lunch')
    expect(masked).toContain('Transit')
    expect(masked).toContain('8 days left in cycle')
  })

  it('总预算图标直接渲染为 SVG，未加载字体时不会显示图标名称', () => {
    const html = renderBudget(false)
    expect(html).toMatch(/<svg[^>]*lucide-wallet/)
    expect(html).not.toContain('>wallet<')
  })
})
