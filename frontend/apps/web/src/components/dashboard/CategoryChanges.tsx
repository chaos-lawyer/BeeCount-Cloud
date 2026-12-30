import type { WorkspaceAnalyticsCategoryRank as Rank } from '@beecount/api-client'
import { useT } from '@beecount/ui'
import { Amount } from '@beecount/web-features'
import { priorPeriods } from '../../lib/budgetPeriods'
import { selectedMonthRange } from '../../lib/homeMetrics'

export function categoryChanges(now: Rank[], before: Rank[]) {
  const changes = new Map<string, {id?: string | null; name: string; change: number}>()
  for (const [group, sign] of [[before, -1], [now, 1]] as const) {
    for (const row of group) {
      const key = row.category_id || 'name:' + row.category_name
      const previous = changes.get(key)?.change ?? 0
      const minor = Math.round(row.total * 100)
      changes.set(key, {id: row.category_id, name: row.category_name,
        change: previous + sign * minor})
    }
  }
  return [...changes.values()].filter(c => c.change)
    .sort((a, b) => Math.abs(b.change) - Math.abs(a.change)).slice(0, 3)
}

export function CategoryChanges({ currency, day, period, rows, previous, onSelect }: {
  currency: string; day: number; period?: string; rows: Rank[]; previous?: Rank[]
  onSelect: (name: string, id?: string | null) => void
}) {
  const t = useT()
  if (!previous) return null
  const [prior] = priorPeriods(selectedMonthRange(day, period).start)
  const changes = categoryChanges(rows, previous)
  return <details className="mt-3 border-t pt-2 text-xs">
    <summary className="cursor-pointer py-2 font-medium">{t('home.periodChart.compare', {period: prior})}</summary>
    {changes.length > 0 ? changes.map(item => <button key={item.id || item.name} type="button"
        onClick={() => onSelect(item.name, item.id)}
        className="flex min-h-10 w-full items-center justify-between gap-2 rounded-md px-2 hover:bg-muted">
        <span className="truncate">{item.name}</span>
        <span>{item.change > 0 ? '+' : '−'}<Amount value={Math.abs(item.change) / 100}
          currency={currency} tone={item.change > 0 ? 'negative' : 'positive'} /> ›</span>
      </button>) : <p>{t('home.ux.noChange')}</p>}
  </details>
}
