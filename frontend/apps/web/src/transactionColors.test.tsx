import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { RecurringRuleRow, WorkspaceAnalytics } from '@beecount/api-client'
import { LocaleProvider } from '@beecount/ui'
import { AnalyticsPanel } from '@beecount/web-features'
import { RecurringScheduleList } from './components/RecurringScheduleList'
import { dictionaries } from './i18n'

vi.mock('./context/SharedLedgerResourcesContext', () => ({ useSharedLedgerResources: () => ({}) }))
vi.mock('./context/AttachmentCacheContext', () => ({ useAttachmentCache: () => ({}) }))
const privacy = vi.hoisted(() => ({ hidden: false }))
vi.mock('./components/AmountVisibility', () => ({ useAmountVisibility: () => [privacy.hidden] }))

function schedule(tx_type: 'income' | 'expense' | 'transfer', hidden = false) {
  privacy.hidden = hidden
  const entry: RecurringRuleRow = {
    id: 'schedule', can_edit: false, revision: 1, status: 'active',
    next_due_at: '2026-12-15T04:00:00Z',
    data: { executed_count: 0, rule: {
      name: 'Schedule', enabled: true, starts_at: '2026-12-15', time_zone: 'Asia/Shanghai',
      interval: 1, frequency: 'monthly', transaction: { tx_type, amount: 16.75, currency: 'USD', native_amount: 123.45 },
    } },
  }
  return renderToStaticMarkup(<LocaleProvider dictionaries={dictionaries}>
    <RecurringScheduleList items={[entry]} ledger="ledger" ledgerName="Test" currency="CNY"
      busy={false} onEdit={vi.fn()} onDelete={vi.fn()} onToggle={vi.fn()} />
  </LocaleProvider>)
}

describe('收入与支出配色', () => {
  it('周期账单按交易类型展示金额，隐藏时移除原币和本位币金额', () => {
    expect(schedule('income')).toContain('recurring-bill-value text-income')
    expect(schedule('expense')).toContain('recurring-bill-value text-expense')
    expect(schedule('transfer')).toContain('recurring-bill-value text-foreground')
    const masked = schedule('expense', true)
    expect(masked).toContain('recurring-bill-value text-foreground">••••••')
    expect(masked).not.toMatch(/16\.75|123\.45/)
  })

  it.each(['income', 'expense'] as const)('统计金额、曲线和分类排行使用可切换的 %s 色', metric => {
    const data: WorkspaceAnalytics = {
      summary: { transaction_count: 1, income_total: 340, expense_total: 100, balance: 240 },
      series: [{ bucket: '2026-01', income: 340, expense: 100, balance: 240 }],
      category_ranks: [{ category_name: 'Travel', total: 37, tx_count: 1 }],
      anomaly_months: [], range: { scope: 'year', metric, period: '2026', start_at: null, end_at: null },
    }
    const html = renderToStaticMarkup(<LocaleProvider dictionaries={dictionaries}>
      <AnalyticsPanel data={data} />
    </LocaleProvider>)
    expect(html).toContain('stroke="rgb(var(--income-rgb))"')
    expect(html).toContain('stroke="rgb(var(--expense-rgb))"')
    expect(html).toMatch(/text-income[^>]*>[^<]*340/)
    expect(html).toMatch(/text-expense[^>]*>[^<]*100/)
    expect(html).toMatch(new RegExp('text-' + metric + '[^>]*>[^<]*37'))
  })
})
