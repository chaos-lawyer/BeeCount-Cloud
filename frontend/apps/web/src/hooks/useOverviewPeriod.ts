import { useEffect, useState } from 'react'
import {
  fetchWorkspaceAnalytics, type AnalyticsScope, type WorkspaceAnalytics,
} from '@beecount/api-client'
import { periodLabel, yearRange } from '@beecount/web-features'
import { useAuth } from '../context/AuthContext'
import { useSyncRefresh } from '../context/SyncSocketContext'
import { budgetPeriodText, priorPeriods } from '../lib/budgetPeriods'
import { budgetCalendarDays } from '../lib/budgetReserve'
import { selectedMonthRange } from '../lib/homeMetrics'

type DefaultScope = Exclude<AnalyticsScope, 'all'>

export function readDefaultScope(key: string): DefaultScope {
  try { return localStorage.getItem(key) === 'year' ? 'year' : 'month' }
  catch { return 'month' }
}

export function overviewRange(scope: AnalyticsScope, period: string, day: number, now = new Date()) {
  const year = period.slice(0, 4)
  const latest = periodLabel(now, day)
  if (scope === 'all') return { current: true }
  const monthly = scope === 'month'
  const { start, end } = monthly ? selectedMonthRange(day, period) : yearRange(Number(year), day)
  const current = monthly ? period === latest : year === latest.slice(0, 4)
  return {
    current,
    query: monthly ? period : year,
    previous: monthly && period > '2000-01' ? priorPeriods(start)[0] : undefined,
    days: current ? budgetCalendarDays(start, now) + 1 : budgetCalendarDays(start, end),
    caption: day === 1 ? undefined : budgetPeriodText(start, end),
  }
}

interface RequestContext {
  ledgerId: string | null
  token: string
  revision: number
  tzOffsetMinutes: number
}
type Result = { key: string; data?: WorkspaceAnalytics; failed?: boolean }

// Keep only the last result of each query. The caller is keyed by user, ledger
// and billing day, and stale responses cannot replace a newer selection.
function useAnalyticsQuery(
  { ledgerId, token, revision, tzOffsetMinutes }: RequestContext,
  scope: AnalyticsScope, metric: 'income' | 'expense', period: string | undefined, enabled: boolean,
) {
  // 同一账期的刷新只触发重新查询。请求期间保留图表和已展开的环比明细。
  const key = JSON.stringify([ledgerId, scope, metric, period, tzOffsetMinutes])
  const [result, setResult] = useState<Result>()
  useEffect(() => {
    if (!enabled) return
    let active = true
    fetchWorkspaceAnalytics(token, { ledgerId: ledgerId || undefined, scope, metric, period, tzOffsetMinutes })
      .then(data => { if (active) setResult({key, data}) })
      .catch(() => { if (active) setResult({key, failed: true}) })
    return () => { active = false }
  }, [enabled, key, ledgerId, metric, period, revision, scope, token, tzOffsetMinutes])
  return enabled && result?.key === key ? result : undefined
}

export function useOverviewPeriod(preference: string, ledgerId: string | null, day: number, hidden: boolean) {
  const { token } = useAuth()
  const key = preference + ':defaultScope'
  const [defaultScope, setDefault] = useState(() => readDefaultScope(key))
  const [unsaved, setUnsaved] = useState(false)
  const [scope, setScope] = useState<AnalyticsScope>(defaultScope)
  const [fixed, setFixed] = useState<string>()
  const [revision, setRevision] = useState(0)
  const retry = () => setRevision(value => value + 1)
  useSyncRefresh(retry)
  const now = new Date()
  const latest = periodLabel(now, day)
  const period = fixed && fixed < latest ? fixed : latest
  const range = overviewRange(scope, period, day, now)
  const context = { ledgerId, token, revision, tzOffsetMinutes: -now.getTimezoneOffset() }
  // OverviewPage already supplies current month/year totals and both rankings
  // for the current year. The all-time snapshot omits category ranks.
  const expense = useAnalyticsQuery(context, scope, 'expense', range.query,
    !range.current || (scope === 'all' && !hidden))
  const income = useAnalyticsQuery(context, scope, 'income', range.query,
    !hidden && !(scope === 'year' && range.current))
  const previous = useAnalyticsQuery(context, 'month', 'expense', range.previous,
    !hidden && !!ledgerId && !!range.previous)

  function onChange(next: AnalyticsScope, value: string) {
    setScope(next)
    setFixed(value === latest ? undefined : value)
  }
  function onDefaultChange(next: DefaultScope) {
    setDefault(next)
    onChange(next, latest)
    try {
      localStorage.setItem(key, next)
      setUnsaved(false)
    } catch { setUnsaved(true) }
  }
  return {
    scope, period, latest, range, onChange, defaultScope, onDefaultChange, unsaved,
    selected: expense?.data, income: income?.data, previous: previous?.data,
    failed: expense?.failed || income?.failed || previous?.failed, retry,
  }
}
