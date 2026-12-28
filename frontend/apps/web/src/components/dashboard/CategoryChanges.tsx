import { useEffect, useState } from 'react'
import { fetchWorkspaceAnalytics, type WorkspaceAnalyticsCategoryRank as Rank } from '@beecount/api-client'
import { useT } from '@beecount/ui'
import { Amount, currentMonthRange } from '@beecount/web-features'
import { useAuth } from '../../context/AuthContext'
import { priorPeriods } from '../../lib/budgetPeriods'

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

export function CategoryChanges({ ledger, currency, day, rows, onSelect }: {
  ledger: string; currency: string; day: number; rows: Rank[]
  onSelect: (name: string, id?: string | null) => void
}) {
  const t = useT()
  const { token } = useAuth()
  const [open, setOpen] = useState(false)
  const [before, setBefore] = useState<Rank[] | null>()
  const [attempt, setAttempt] = useState(0)
  const period = priorPeriods(currentMonthRange(day).start)[0]
  useEffect(() => {
    if (!open) return
    let active = true
    setBefore(undefined)
    fetchWorkspaceAnalytics(token, {scope: 'month', metric: 'expense', ledgerId: ledger, period,
      tzOffsetMinutes: -new Date().getTimezoneOffset()})
      .then(result => { if (active) setBefore(result.category_ranks) })
      .catch(() => { if (active) setBefore(null) })
    return () => { active = false }
  }, [token, ledger, open, period, attempt])
  const changes = before && categoryChanges(rows, before)
  return <details className="mt-3 border-t pt-2 text-xs" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer py-2 font-medium">{t('home.ux.compare', {period})}</summary>
    {changes == null ? before === null ?
      <button type="button" className="py-2 text-primary" onClick={() => setAttempt(n => n + 1)}>{t('recon.retry')}</button>
      : <p>{t('common.loading')}</p> :
      changes.length > 0 ? changes.map(item => <button key={item.id || item.name} type="button"
        onClick={() => onSelect(item.name, item.id)}
        className="flex min-h-10 w-full items-center justify-between gap-2 rounded-md px-2 hover:bg-muted">
        <span className="truncate">{item.name}</span>
        <span>{item.change > 0 ? '+' : '−'}<Amount value={Math.abs(item.change) / 100}
          currency={currency} tone={item.change > 0 ? 'negative' : 'positive'} /> ›</span>
      </button>) : <p>{t('home.ux.noChange')}</p>}
  </details>
}
