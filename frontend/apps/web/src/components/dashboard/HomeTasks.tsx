import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ChartPie, ChevronRight, CreditCard, FileCheck2, Receipt, Repeat2, type LucideIcon } from 'lucide-react'
import {
  fetchReadTransactions, reconciliation, type ReadBudget, type ReadLedger, type ReadTransaction,
  type StatementSummary, type WorkspaceAccount,
} from '@beecount/api-client'
import { useT } from '@beecount/ui'
import {
  Amount, currentMonthRange, formatCreditMonthDay, formatTransactionTime, TransactionDateButton, type BudgetUsage, type CreditCardStatement,
} from '@beecount/web-features'

import { budgetCalendarDays } from '../../lib/budgetReserve'
import { RecurringNotices } from '../RecurringNotices'
import { useRecurringRules } from '../../context/RecurringContext'
import { useAuth } from '../../context/AuthContext'
import { useSyncRefresh } from '../../context/SyncSocketContext'
import { CREDIT_ALLOCATION_CHANGED, loadCreditCardStatementsBatch } from '../../lib/creditStatementLoader'
import { dueCandidates, nearingBudgets } from '../../lib/homeMetrics'
import { outstandingMinor } from '../../lib/reimbursementBatch'
import { addTransactionForDate, dispatchOpenDetailAccount, dispatchOpenDetailTx } from '../../lib/txDialogEvents'

const pageSize = 20
const rowStyle = 'flex min-h-11 w-full items-center justify-between gap-3 rounded-md px-2 text-left hover:bg-accent'

type Props = {
  ledger: ReadLedger
  budgets: ReadBudget[]
  accounts: WorkspaceAccount[]
  usage: Record<string, BudgetUsage>
  hidden: boolean
  days?: number
}

function TaskGroup({ title, hint, count, more, children, icon: Icon, color, expandedHeight }: {
  icon: LucideIcon
  expandedHeight?: string
  color: string
  hint?: string
  title: string
  count: number
  more?: boolean
  children: ReactNode
}) {
  return <details className="group min-w-0">
    <summary className="flex min-h-[72px] cursor-pointer list-none items-center gap-3 rounded-md py-2 hover:bg-muted/50 [&::-webkit-details-marker]:hidden">
      <span className={`grid size-9 shrink-0 place-items-center rounded-xl ${color}`}><Icon size={18} aria-hidden /></span>
      <span className="min-w-0 flex-1">
        <span className="block font-medium">{title}</span>
        {hint && <span className="mt-0.5 block truncate text-[13px] text-muted-foreground">{hint}</span>}
      </span>
      <span className="flex items-center gap-2 font-medium tabular-nums">
        {count}{more && '+'}
        <ChevronRight className="size-4 text-muted-foreground transition-transform group-open:rotate-90" aria-hidden />
      </span>
    </summary>
    <div className={`${expandedHeight ?? 'max-h-64'} divide-y overflow-y-auto text-[13px]`}>{children}</div>
  </details>
}

type CardDue = { account: WorkspaceAccount; bill: CreditCardStatement }

export function HomeTasks({ ledger, accounts, budgets, usage, hidden, days }: Props) {
  const t = useT()
  const { token } = useAuth()
  const { notices, list, error, refresh: refreshRules } = useRecurringRules()
  const [refresh, setRefresh] = useState(0)
  const [limit, setLimit] = useState(pageSize)
  const [bank, setBank] = useState<StatementSummary[] | null>()
  const [pending, setPending] = useState<ReadTransaction[] | null>()
  const [cards, setCards] = useState<CardDue[] | null>()
  const [incomplete, setIncomplete] = useState(false)
  const id = ledger.ledger_id
  const personal = ledger.role === 'owner'
  const reload = () => setRefresh(n => n + 1)
  useSyncRefresh(reload)
  useEffect(() => {
    window.addEventListener(CREDIT_ALLOCATION_CHANGED, reload)
    return () => window.removeEventListener(CREDIT_ALLOCATION_CHANGED, reload)
  }, [])

  useEffect(() => {
    let active = true
    if (personal) {
      reconciliation.list(token).then(rows => {
        if (active) setBank(rows.filter(row => (row.ledger_id === id || !row.ledger_id)
          && (row.status !== 'complete' || !row.has_checkpoint)))
      }).catch(() => { if (active) setBank(null) })
    } else setBank([])
    return () => { active = false }
  }, [token, id, personal, refresh])

  useEffect(() => {
    const controller = new AbortController()
    const signal = controller.signal
    fetchReadTransactions(token, id, { reimbursement: 'pending', limit: limit + 1, signal })
      .then(rows => {
        if (!signal.aborted) setPending(rows.filter(row => row.ledger_id === id
          && row.financial_details?.reimbursable && !row.financial_details.reimbursement_closed
          && outstandingMinor(row) > 0))
      }).catch(() => { if (!signal.aborted) setPending(null) })
    return () => controller.abort()
  }, [token, id, limit, refresh])

  useEffect(() => {
    let active = true
    const now = new Date()
    const candidates = personal ? dueCandidates(accounts, now) : []
    setCards(undefined)
    loadCreditCardStatementsBatch(token, candidates, now).then(bills => {
      if (!active) return
      setIncomplete(candidates.some(account => !bills[account.id] &&
        (account.tx_count !== 0 || account.balance !== account.initial_balance)))
      setCards(candidates.map(account => ({account, bill: bills[account.id]}))
        .filter(row => row.bill?.remainingDue > 0)
        .sort((a, b) => a.bill.cycle.daysUntilDue! - b.bill.cycle.daysUntilDue!))
    }).catch(() => { if (active) setCards(null) })
    return () => { active = false }
  }, [token, personal, accounts, refresh])

  const { start, end } = currentMonthRange(ledger.month_start_day ?? 1)
  const periodLength = budgetCalendarDays(start, end)
  const alerts = nearingBudgets(budgets, usage)
  const hasErrors = !!error || incomplete || bank === null || cards === null || pending === null
  const loading = (!list && !error) || bank === undefined || cards === undefined || pending === undefined
  const count = notices.length + alerts.length + (bank?.length ?? 0) + (cards?.length ?? 0) + Math.min(limit, pending?.length ?? 0)
  const hasTasks = count > 0
  return <section className="flex min-h-[260px] min-w-0 flex-col rounded-[14px] border bg-card px-4 py-4 text-sm lg:px-[22px]">
    <div className="flex min-h-9 items-center justify-between gap-2">
      <h2 className="flex items-center gap-2 text-[17px] font-semibold">{t('home.ux.tasks')}
        {hasTasks && <span className="rounded-md bg-muted px-1.5 py-0.5 text-xs font-medium text-muted-foreground">
          {count}{pending && pending.length > limit && '+'}
        </span>}
      </h2>
      <Link to="/app/budgets" className="flex items-center gap-1 text-[13px] font-medium text-muted-foreground hover:underline">
        {t('nav.budgets')}<ChevronRight aria-hidden className="size-4" />
      </Link>
    </div>
    {hasErrors && <p role="alert" className="text-xs text-muted-foreground">{t('home.ux.partial')}
      <button type="button" className="ml-2 text-primary underline" onClick={() => { reload(); void refreshRules() }}>{t('recon.retry')}</button>
    </p>}
    {!hasTasks && !hasErrors && <p role="status" className="flex flex-1 items-center justify-center py-4 text-sm text-muted-foreground">
      {t(loading ? 'common.loading' : 'home.ux.empty')}
    </p>}
    {hasTasks && <div className="mt-1 min-w-0 divide-y">
      {bank && bank.length > 0 && <TaskGroup count={bank.length} icon={FileCheck2}
        color="bg-blue-50 text-blue-800 dark:bg-blue-950 dark:text-blue-200"
        hint={[bank[0].bank, bank[0].period_end].filter(Boolean).join(' · ')} title={t('home.ux.toReview')}>
        {bank.map(row => <Link key={row.id} className={rowStyle} to={'/app/reconciliation?statement=' + encodeURIComponent(row.id)}>
          <span className="truncate">{row.bank} · {row.period_end}</span>
          <span>{row.ledger_id ? row.processed + '/' + row.total : t('home.ux.unbound')}</span>
        </Link>)}
      </TaskGroup>}
      {cards && cards.length > 0 && <TaskGroup count={cards.length} icon={CreditCard}
        color="bg-orange-50 text-orange-900 dark:bg-orange-950 dark:text-orange-200"
        hint={cards[0].account.name + ' · ' + formatCreditMonthDay(cards[0].bill.cycle.dueDate!)} title={t('home.ux.toPay')}>
        {cards.map(({account, bill}) => <button type="button" key={account.id} className={rowStyle}
          onClick={() => dispatchOpenDetailAccount(account, { defaultScope: 'all' })}>
          <span className="truncate">{account.name} · {formatCreditMonthDay(bill.cycle.dueDate!)} · {t(
            bill.decision?.amount_minor != null ? 'accounts.credit.actual.actual' : 'accounts.credit.actual.estimate',
          )}</span>
          {hidden ? '••••••' : <Amount compact={false} value={bill.remainingDue} currency={account.currency || ledger.currency} tone="negative" />}
        </button>)}
      </TaskGroup>}
      {alerts.length > 0 && <TaskGroup count={alerts.length} icon={ChartPie}
        color="bg-secondary text-secondary-foreground"
        hint={alerts[0].category_name || t('budgets.type.total')} title={t('home.ux.budgets')}>
        {alerts.map(row => <Link key={row.id} className={rowStyle} to={'/app/budgets?budget=' + encodeURIComponent(row.id)}>
          <span className="truncate">{row.type === 'total' ? t('budgets.type.total') : row.category_name || t('budgets.type.category')}</span>
          {hidden ? '••••••' : <Amount compact={false} value={row.amount - usage[row.id].used} currency={ledger.currency} />}
        </Link>)}
      </TaskGroup>}
      {pending && pending.length > 0 && <TaskGroup count={Math.min(limit, pending.length)}
        icon={Receipt} color="bg-teal-50 text-teal-800 dark:bg-teal-950 dark:text-teal-200"
        hint={pending[0].category_name || undefined} more={pending.length > limit}
        title={t('home.ux.toCollect')}>
        {pending.slice(0, limit).map(row => {
          const day = formatTransactionTime(row.happened_at, 'date')
          return <div key={row.id} className={rowStyle + ' relative'}>
            <span className="truncate [&>button]:relative [&>button]:z-10">
              <TransactionDateButton day={day} onAddForDate={addTransactionForDate(ledger)}>
                {day}
              </TransactionDateButton>
              {' · '}{row.note || row.category_name}
            </span>
            {hidden ? '••••••' : <Amount compact={false} value={outstandingMinor(row) / 100} currency={row.currency_code || ledger.currency} />}
            <button type="button" className="absolute inset-0 rounded-md focus-visible:ring-2 focus-visible:ring-ring"
              aria-label={[t('detail.transaction.title'), day, row.note || row.category_name].join(' ')}
              onClick={() => dispatchOpenDetailTx({...row, ledger_id: id, ledger_name: ledger.ledger_name,
                created_by_user_id: row.created_by_user_id ?? null, created_by_email: row.created_by_email ?? null})} />
          </div>
        })}
        {pending.length > limit && limit < 1999 && <button type="button" className={rowStyle}
          onClick={() => setLimit(n => Math.min(n + pageSize, 1999))}>{t('batchReimbursement.more')}</button>}
      </TaskGroup>}
      {notices.length > 0 && <TaskGroup count={notices.length} icon={Repeat2} expandedHeight="max-h-[min(55dvh,28rem)]"
        color="bg-violet-50 text-violet-800 dark:bg-violet-950 dark:text-violet-200"
        title={t('nav.recurring')}
        hint={t('recurring.notice.' + notices[0].kind) + ' · ' + notices[0].row.data.rule.name}>
        <RecurringNotices ledger={id} currency={ledger.currency} hidden={hidden} />
        <Link className={rowStyle} to="/app/recurring">
          {t('recurring.manage')}<ChevronRight className="size-4" aria-hidden />
        </Link>
      </TaskGroup>}
    </div>}
    {days != null && <div className="mt-auto pt-2">
      <div className="flex items-center justify-between border-t pt-4 text-[13px] text-muted-foreground">
        <span>{t('home.ux.active', {scope: t('home.scope.month')})}</span>
        <span className="tabular-nums"><strong className="text-foreground">{days}</strong> / {periodLength} {t('home.hero.daysUnit')}</span>
      </div>
      <div className="mt-2.5 flex gap-0.5" aria-hidden>
        {Array.from({length:periodLength}, (_, i) => (
          <span key={i} className={`h-3 flex-1 rounded-[2px] ${i < days ? 'bg-primary' : 'bg-muted'}`} />
        ))}
      </div>
    </div>}
  </section>
}
