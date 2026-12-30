import type { WorkspaceAnalyticsSummary, WorkspaceLedgerCounts } from '@beecount/api-client'
import { Amount } from '@beecount/web-features'
import { useT } from '@beecount/ui'

interface Props {
  summary?: WorkspaceAnalyticsSummary
  ledgerCounts?: WorkspaceLedgerCounts
  elapsed?: number
  ongoing: boolean
  currency?: string
}

export function HomeHabitStats({ summary, ledgerCounts, elapsed, ongoing, currency = 'CNY' }: Props) {
  const t = useT()
  const income = summary?.income_total ?? 0
  const expense = summary?.expense_total ?? 0
  const usage = ledgerCounts?.days_since_first_tx ?? 0
  const count = ledgerCounts?.tx_count ?? 0
  const savingRate = income > 0 ? (income - expense) / income * 100 : null
  return (
    <dl className="grid gap-4 rounded-xl border border-border/60 bg-card px-4 py-3 text-xs text-muted-foreground sm:grid-cols-3">
      <div>
        <dt>{t('home.ux.daily')}</dt>
        <dd className="mt-1 text-lg font-semibold text-foreground">
          {summary && elapsed ? <Amount value={expense / elapsed} currency={currency} showCurrency bold size="lg" tone="negative" /> : '—'}
        </dd>
        {!!elapsed && <dd>{t(ongoing ? 'home.ux.elapsed' : 'home.period.days', { n: elapsed })}</dd>}
      </div>
      <div>
        <dt>{t('home.ux.saving')}</dt>
        <dd className="mt-1 font-mono text-lg font-semibold tabular-nums text-foreground">
          {savingRate === null ? '—' : savingRate.toFixed(1) + '%'}
        </dd>
        {summary && income === 0 && <dd>{t('home.period.noIncome')}</dd>}
      </div>
      <div>
        <dt>{t('home.ux.lifetime')}</dt>
        <dd className="mt-1 font-mono text-lg font-semibold tabular-nums text-foreground">
          {usage > 0 ? (count / usage).toFixed(2) : '—'}
          <span className="ml-1 text-xs font-normal text-muted-foreground">{t('home.habit.routine.unit')}</span>
        </dd>
        {ledgerCounts && <dd>{t('home.ux.totalCount', { n: count.toLocaleString() })}</dd>}
      </div>
    </dl>
  )
}
