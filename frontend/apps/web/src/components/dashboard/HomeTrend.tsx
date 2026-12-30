import { useMemo, useState } from 'react'
import { Area, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis, type XAxisTickContentProps } from 'recharts'

import type { WorkspaceAnalyticsSeriesItem as Entry } from '@beecount/api-client'
import { useLocale, useT } from '@beecount/ui'
import { periodLabel, TransactionDateButton } from '@beecount/web-features'
import { selectedMonthRange } from '../../lib/homeMetrics'

export type Scope = 'month' | 'year' | 'all'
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

// Both the local and remote backends send billing months for the all-time view.
function annualSeries(series: Entry[]) {
  const years = new Map<string, { income: number; expense: number }>()
  for (const row of series) {
    const year = row.bucket.slice(0, 4)
    const totals = years.get(year) ?? { income: 0, expense: 0 }
    totals.income += Math.round(row.income * 100)
    totals.expense += Math.round(row.expense * 100)
    years.set(year, totals)
  }
  return [...years.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([bucket, { income, expense }]) => ({
      bucket, income: income / 100, expense: expense / 100, balance: (income - expense) / 100,
    }))
}

export function periodSeries(
  series: Entry[], scope: Scope, startDay: number, period?: string, now = new Date(),
): Entry[] {
  if (!series.length) return []
  if (scope === 'all') return annualSeries(series)
  const daily = scope === 'month'
  const { start, end } = selectedMonthRange(startDay, period, now)
  const year = (period || series[0].bucket).slice(0, 4)
  const buckets = daily ? dailyBuckets(start, end)
    : Array.from({ length: 12 }, (_, i) => year + '-' + String(i + 1).padStart(2, '0'))
  const rows = new Map(series.map(row => [row.bucket, row]))
  const populated = buckets.filter(bucket => rows.has(bucket))
  if (!populated.length) return []
  const today = daily ? dayKey(now) : periodLabel(now, startDay)
  const last = populated[populated.length - 1]
  return buckets.filter(bucket => bucket <= today || bucket <= last)
    .map(bucket => rows.get(bucket) ?? { bucket, income: 0, expense: 0, balance: 0 })
}

export function cumulativeTrend(
  series: Entry[], metric: Metric, scope: Scope, startDay: number, previous?: Entry[], now = new Date(),
  period?: string,
) {
  const entries = periodSeries(series, scope, startDay, period, now)
  if (!entries.length) return []
  const { start } = selectedMonthRange(startDay, period, now)
  const before = new Map(previous?.map(entry => [entry.bucket, entry]))
  const priorDays = scope === 'month' && before.size
    ? dailyBuckets(new Date(start.getFullYear(), start.getMonth() - 1, start.getDate()), start)
    : []
  const prior = priorDays.some(day => before.has(day)) ? priorDays : []
  let sum = 0
  let priorSum = 0
  const value = (item?: Entry) => item ? Math.round(100 * (metric === 'balance'
    ? item.income - item.expense : item.expense)) : 0
  return entries.map((entry, i) => {
    sum += value(entry)
    if (prior[i]) priorSum += value(before.get(prior[i]))
    return { bucket: entry.bucket, total: sum / 100, before: prior[i] ? priorSum / 100 : undefined }
  })
}

// Recharts skips ticks on narrow screens. Keep the full local day from the
// bucket (including the year), and leave the plot free for hover/touch details.
export function dayAxisTick(scope: Scope, onAddForDate?: (day: string) => void, compact = false) {
  if (scope !== 'month' || !onAddForDate) return undefined
  return ({ x, y, payload, className }: Pick<XAxisTickContentProps, 'x' | 'y' | 'payload' | 'className'>) => (
    <foreignObject x={Number(x) - 20} y={Number(y) - (compact ? 6 : 10)} width={40} height={24}
      className={className} fontSize={compact ? 11 : 12}>
      <TransactionDateButton day={payload.value} onAddForDate={onAddForDate}
        className="inline-flex size-full items-center justify-center text-muted-foreground focus-visible:-outline-offset-2">
        {payload.value.slice(5)}
      </TransactionDateButton>
    </foreignObject>
  )
}

export function HomeTrend({ series, previous, scope, period, startDay, hidden, placeholder, onAddForDate }: {
  series: Entry[]
  previous?: Entry[]
  scope: Scope
  period?: string
  startDay: number
  hidden: boolean
  placeholder?: string
  onAddForDate?: (day: string) => void
}) {
  const t = useT()
  const {locale} = useLocale()
  const [metric, setMetric] = useState<Metric>('expense')
  const data = useMemo(() => cumulativeTrend(series, metric, scope, startDay, previous, undefined, period),
    [series, metric, scope, startDay, previous, period])
  const chartLabel = t(metric === 'expense' ? 'home.cumulative' : 'home.hero.balanceAccum')
  const seriesColor = metric === 'expense' ? 'rgb(var(--expense-rgb))' : 'hsl(var(--foreground))'
  const comparison = data.some(row => row.before != null)
  const ticks = useMemo(() => new Intl.NumberFormat(locale, {notation: 'compact', maximumFractionDigits: 1}), [locale])
  return (
    <section className="flex min-h-[292px] min-w-0 flex-col gap-3 rounded-[14px] border bg-card px-4 py-4 lg:px-[22px]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-[17px] font-semibold">{t('home.trends')}</h2>
        <div className="flex rounded-[9px] bg-background p-1">
          {(['expense', 'balance'] as const).map(item =>
            <button type="button" key={item} onClick={() => setMetric(item)} aria-pressed={metric === item}
              className="rounded-md px-3 py-1 text-xs font-medium text-muted-foreground hover:text-foreground aria-pressed:bg-secondary aria-pressed:text-secondary-foreground">
              {t(item === 'expense' ? 'enum.txType.expense' : 'analytics.summary.balance')}
            </button>)}
        </div>
      </div>
      {hidden || !data.length
        ? <div className="grid flex-1 place-items-center text-sm text-muted-foreground">
            {hidden ? t('home.amountsHidden') : placeholder ?? t('home.hero.noTx')}
          </div>
        : <>
          <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
            <span className="flex items-center gap-2"><span className="h-[3px] w-4 rounded" style={{backgroundColor: seriesColor}} />{chartLabel}</span>
            {comparison && <span className="flex items-center gap-2"><span className="w-4 border-t-2 border-dashed border-muted-foreground" />{t('home.priorPeriod')}</span>}
          </div>
          <div className="relative min-h-[176px] flex-1 text-xs">
            <div className="absolute inset-0">
              <ResponsiveContainer width="100%" height="100%">
                <ComposedChart data={data} margin={{ top: 9, right: 8, bottom: 0, left: 0 }}>
                  <defs>
                    <linearGradient id="beeOverviewTrend" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0%" stopColor={seriesColor} stopOpacity={0.17} />
                      <stop offset="100%" stopColor={seriesColor} stopOpacity={0.01} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid vertical={false} stroke="hsl(var(--border))" strokeDasharray="4 4" />
                  <XAxis dataKey="bucket" stroke="hsl(var(--muted-foreground))" tickLine={false} axisLine={false}
                    tick={dayAxisTick(scope, onAddForDate) ?? true}
                    interval="preserveStartEnd" minTickGap={20} tickMargin={10} tickFormatter={key => scope === 'all' ? key : key.slice(5)} />
                  <YAxis width={49} tickMargin={8} stroke="hsl(var(--muted-foreground))" tickLine={false}
                    axisLine={false} tickFormatter={value => ticks.format(value)} />
                  <Tooltip cursor={{ stroke: 'hsl(var(--muted-foreground))' }}
                    contentStyle={{ background: 'hsl(var(--popover))', color: 'hsl(var(--popover-foreground))',
                      border: '1px solid hsl(var(--border))', borderRadius: 8 }}
                    formatter={value => Number(value).toLocaleString(locale, {minimumFractionDigits: 2, maximumFractionDigits: 2})} />
                  {comparison && <Line type="linear" dataKey="before" name={t('home.priorPeriod')} stroke="hsl(var(--muted-foreground))"
                    strokeDasharray="5 5" strokeWidth={1.6} dot={false} isAnimationActive={false} />}
                  <Area type="linear" dataKey="total" name={chartLabel} stroke={seriesColor} strokeWidth={2.5}
                    dot={data.length === 1} isAnimationActive={false} fill="url(#beeOverviewTrend)" fillOpacity={1} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>
          </div>
        </>}
    </section>
  )
}
