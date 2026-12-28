import type { WorkspaceAnalyticsCategoryRank, WorkspaceCategory } from '@beecount/api-client'
import { periodLabel } from '@beecount/web-features'

export function budgetPeriodText(start: Date, end: Date) {
  const last = new Date(end.getFullYear(), end.getMonth(), end.getDate() - 1)
  const format = (d: Date) => [d.getFullYear(), d.getMonth() + 1, d.getDate()]
    .map((n) => String(n).padStart(2, '0')).join('/')
  return `${format(start)} – ${format(last)}`
}

export function priorPeriods(start: Date) {
  return [1, 2, 3].map(n => periodLabel(new Date(start.getFullYear(), start.getMonth() - n, 1), 1))
}

// No activity in a closed period contributes zero to the median.
// Key on the stable category ID. Names may change or be duplicated.
export function suggestBudgets(periods: WorkspaceAnalyticsCategoryRank[][], categories: WorkspaceCategory[]) {
  if (periods.length !== 3) return []
  const totals = periods.map(rows => new Map(rows.map(row => [row.category_id, row.total])))
  return categories
    .filter(c => c.kind === 'expense' && Number(c.level) === 1)
    .map(({id, name}) => {
      const median = totals.map(month => month.get(id) ?? 0).sort((a, b) => a - b)[1]
      return {id, name, amount: Math.round(median * 100) / 100}
    })
    .filter(c => c.amount > 0)
    .sort((a, b) => b.amount - a.amount)
}
