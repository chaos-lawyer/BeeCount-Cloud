import { useMemo, useState } from 'react'
import { Area, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'

import type { WorkspaceAnalyticsSeriesItem as Entry } from '@beecount/api-client'
import { useLocale, useT } from '@beecount/ui'
import { currentMonthRange } from '@beecount/web-features'

type Scope = 'month' | 'year' | 'all'
type Metric = 'expense' | 'balance'

const dayKey = (date: Date) => [date.getFullYear(), date.getMonth() + 1, date.getDate()]
  .map(n => String(n).padStart(2, '0')).join('-')

// The analytics endpoint returns sparse local dates. Match by day *within* the
// billing cycle, rather than calendar date or transaction index. Do not invent
// a comparison when the previous period is missing or shorter.
function dailyBuckets(start: Date, end: Date) {
  const days: string[] = []
  for (const d = new Date(start); d < end; d.setDate(d.getDate() + 1)) days.push(dayKey(d))
  return days
}

export function cumulativeTrend(
  series: Entry[], metric: Metric, scope: Scope, startDay: number, previous?: Entry[], now = new Date(),
) {
  if (!series.length) return []
  const {start, end} = currentMonthRange(startDay, now)
  const daily = scope === 'month'
  const current = new Map(series.map(entry => [entry.bucket, entry]))
  const before = new Map(previous?.map(entry => [entry.bucket, entry]))
  const ordered = [...current.keys()].sort()
  const last = ordered[ordered.length - 1]
  const today = dayKey(now)
  const buckets = daily ? dailyBuckets(start, end).filter(key => key <= today || key <= last)
    : ordered
  if (daily && !buckets.some(day => current.has(day))) return []
  const priorDays = daily && before.size
    ? dailyBuckets(new Date(start.getFullYear(), start.getMonth() - 1, start.getDate()), start)
    : []
  const prior = priorDays.some(day => before.has(day)) ? priorDays : []
  let sum = 0
  let priorSum = 0
  const value = (item?: Entry) => item ? Math.round(100 * (metric === 'balance'
    ? item.income - item.expense : item.expense)) : 0
  return buckets.map((bucket, i) => {
    sum += value(current.get(bucket))
    if (prior[i]) priorSum += value(before.get(prior[i]))
    return { bucket, total: sum / 100, before: prior[i] ? priorSum / 100 : undefined }
  })
}

export function HomeTrend({ series, previous, scope, startDay, hidden }: {
  series: Entry[]
  previous?: Entry[]
  scope: Scope
  startDay: number
  hidden: boolean
}) {
  const t = useT()
  const {locale} = useLocale()
  const [metric, setMetric] = useState<Metric>('expense')
  const data = useMemo(() => cumulativeTrend(series, metric, scope, startDay, previous),
    [series, metric, scope, startDay, previous])
  const chartLabel = t(metric === 'expense' ? 'home.cumulative' : 'home.hero.balanceAccum')
  const comparison = data.some(row => row.before != null)
  const ticks = useMemo(() => new Intl.NumberFormat(locale, {notation: 'compact', maximumFractionDigits: 1}), [locale])
  return (
    <section className="flex min-h-[292px] min-w-0 flex-col gap-3 rounded-2xl border bg-card px-4 py-4 lg:px-[22px]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[17px] font-semibold">{t('home.trends')}</h2>
        <div className="flex rounded-[9px] bg-background p-1">
          {(['expense', 'balance'] as const).map(item =>
            <button type="button" key={item} onClick={() => setMetric(item)} aria-pressed={metric === item}
              className="rounded-md px-3 py-1 text-xs font-medium text-muted-foreground hover:text-foreground aria-pressed:bg-card aria-pressed:text-foreground aria-pressed:shadow-sm">
              {t(item === 'expense' ? 'enum.txType.expense' : 'analytics.summary.balance')}
            </button>)}
        </div>
      </div>
      {hidden || !data.length
        ? <div className="grid flex-1 place-items-center text-sm text-muted-foreground">
            {t(hidden ? 'home.amountsHidden' : 'home.hero.noTx')}
          </div>
        : <>
          <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
            <span className="flex items-center gap-2"><span className="h-[3px] w-4 rounded bg-[#09675d] dark:bg-[#8cdbce]" />{chartLabel}</span>
            {comparison && <span className="flex items-center gap-2"><span className="w-4 border-t-2 border-dashed border-muted-foreground" />{t('home.priorPeriod')}</span>}
          </div>
          <div className="relative min-h-[176px] flex-1 text-xs text-[#09675d] dark:text-[#8cdbce]">
            <div className="absolute inset-0">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={data} margin={{ top: 9, right: 8, bottom: 0, left: 0 }}>
                  <defs>
                    <linearGradient id="beeOverviewTrend" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor="currentColor" stopOpacity={0.17} />
                      <stop offset="100%" stopColor="currentColor" stopOpacity={0.01} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid vertical={false} stroke="hsl(var(--border))" strokeDasharray="4 4" />
                  <XAxis dataKey="bucket" stroke="hsl(var(--muted-foreground))" tickLine={false} axisLine={false}
                    minTickGap={24} tickMargin={10} tickFormatter={key => scope === 'month' ? key.slice(5) : key} />
                  <YAxis width={49} tickMargin={8} stroke="hsl(var(--muted-foreground))" tickLine={false}
                    axisLine={false} tickFormatter={value => ticks.format(value)} />
                  <Tooltip cursor={{ stroke: 'hsl(var(--muted-foreground))' }}
                    contentStyle={{ background: 'hsl(var(--popover))', color: 'hsl(var(--popover-foreground))',
                      border: '1px solid hsl(var(--border))', borderRadius: 8 }}
                    formatter={value => Number(value).toLocaleString(locale, {minimumFractionDigits: 2, maximumFractionDigits: 2})} />
                  {comparison && <Line type="linear" dataKey="before" name={t('home.priorPeriod')} stroke="hsl(var(--muted-foreground))"
                    strokeDasharray="5 5" strokeWidth={1.6} dot={false} isAnimationActive={false} />}
                  <Area type="linear" dataKey="total" name={chartLabel} stroke="currentColor" strokeWidth={2.5}
                    dot={data.length === 1} isAnimationActive={false} fill="url(#beeOverviewTrend)" fillOpacity={1} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          </div>
        </>}
    </section>
  )
}
