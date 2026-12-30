import { useMemo } from 'react'
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis
} from 'recharts'
import { Card, CardContent, CardHeader, CardTitle, useLocale, useT } from '@beecount/ui'

import type { WorkspaceAnalyticsSeriesItem } from '@beecount/api-client'
import { formatCompactTick } from '../../i18n/format'
import { dayAxisTick, periodSeries, type Scope } from './HomeTrend'

interface Props {
  children?: React.ReactNode
  data: WorkspaceAnalyticsSeriesItem[]
  scope?: Scope
  period?: string
  startDay?: number
  title?: string
  onAddForDate?: (day: string) => void
}

export function MonthlyTrendBars({ data, children, scope = 'year', period, startDay = 1, title, onAddForDate }: Props) {
  const t = useT()
  const { locale } = useLocale()
  const chinese = locale.startsWith('zh')
  const points = useMemo(() => periodSeries(data, scope, startDay, period), [data, scope, startDay, period])
  const defaultTitle = scope === 'month' ? t('home.periodChart.days')
    : scope === 'all' ? t('home.periodChart.years') : t('home.trendBars.title')
  const fmt = (v: number) => v.toLocaleString(locale, { maximumFractionDigits: 2 })

  return (
    <Card className="bc-panel overflow-hidden">
      <CardHeader>
        <CardTitle className="text-base">{title || defaultTitle}</CardTitle>
      </CardHeader>
      <CardContent>
        {points.length === 0 ? (
          <div className="flex h-48 items-center justify-center text-xs text-muted-foreground">
            {t('home.trendBars.empty')}
          </div>
        ) : (
          <div className="h-56 overflow-x-auto overflow-y-hidden">
            {/* 只允许柱距所需的最小宽度触发横向滚动。将图表取整产生的溢出限制在测量框内，
                避免滚动条反复改变 ResizeObserver 读到的宽高。 */}
            <ResponsiveContainer className="overflow-hidden" width="100%" height="100%" minWidth={points.length * 10 + 68}>
              <ComposedChart data={points} barGap={points.length > 12 ? 1 : 4} margin={{ left: 0, right: 8, top: 8, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
                <XAxis
                  dataKey="bucket"
                  tick={dayAxisTick(scope, onAddForDate, true) ?? { fill: 'hsl(var(--muted-foreground))', fontSize: 11 }}
                  stroke="hsl(var(--border))"
                  tickFormatter={key => scope === 'all' ? key : key.slice(5)}
                  interval="preserveStartEnd"
                  minTickGap={12}
                />
                <YAxis
                  tick={{ fill: 'hsl(var(--muted-foreground))', fontSize: 11 }}
                  stroke="hsl(var(--border))"
                  tickFormatter={(v) =>
                    formatCompactTick(v, { chinese, wanUnit: t('common.unit.10k') })
                  }
                />
                <Tooltip
                  contentStyle={{
                    background: 'hsl(var(--popover))',
                    border: '1px solid hsl(var(--border))',
                    borderRadius: 6,
                    fontSize: 12
                  }}
                  cursor={{ fill: 'hsl(var(--muted) / 0.4)' }}
                  formatter={((v: number, name: string) => {
                    const label =
                      name === 'income'
                        ? t('home.trendBars.income')
                        : name === 'expense'
                          ? t('home.trendBars.expense')
                          : name === 'balance'
                            ? t('home.trendBars.balance')
                            : name
                    return [fmt(v), label]
                  }) as unknown as never}
                />
                <Legend
                  iconType="circle"
                  wrapperStyle={{ fontSize: 11 }}
                  formatter={(v: string) =>
                    v === 'income'
                      ? t('home.trendBars.income')
                      : v === 'expense'
                        ? t('home.trendBars.expense')
                        : v === 'balance'
                          ? t('home.trendBars.balance')
                          : v
                  }
                />
                {/* 收支柱与用户配色同步，净额折线使用中性前景色。 */}
                <Bar
                  isAnimationActive={false}
                  dataKey="income"
                  fill="rgb(var(--income-rgb))"
                  radius={[4, 4, 0, 0]}
                />
                <Bar
                  isAnimationActive={false}
                  dataKey="expense"
                  fill="rgb(var(--expense-rgb))"
                  radius={[4, 4, 0, 0]}
                />
                <Line
                  isAnimationActive={false}
                  type="monotone"
                  dataKey="balance"
                  stroke="hsl(var(--foreground))"
                  strokeWidth={2}
                  dot={points.length > 12 ? false : { fill: 'hsl(var(--foreground))', r: 3 }}
                  activeDot={{ r: 5 }}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        )}
        {children}
      </CardContent>
    </Card>
  )
}
