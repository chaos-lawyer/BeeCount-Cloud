import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ChevronRight } from 'lucide-react'
import {
  fetchReadTransactions, reconciliation, type ReadBudget, type ReadLedger, type ReadTransaction,
  type StatementSummary, type WorkspaceAccount,
} from '@beecount/api-client'
import { useT } from '@beecount/ui'
import {
  Amount, formatCreditMonthDay, formatTransactionTime, type BudgetUsage, type CreditCardStatement,
} from '@beecount/web-features'

import { useAuth } from '../../context/AuthContext'
import { useSyncRefresh } from '../../context/SyncSocketContext'
import { CREDIT_ALLOCATION_CHANGED, loadCreditCardStatementsBatch } from '../../lib/creditStatementLoader'
import { dueCandidates, nearingBudgets } from '../../lib/homeMetrics'
import { outstandingMinor } from '../../lib/reimbursementBatch'
import { dispatchOpenDetailAccount, dispatchOpenDetailTx } from '../../lib/txDialogEvents'

const pageSize = 20
const rowStyle = 'flex min-h-11 w-full items-center justify-between gap-3 rounded-md px-2 text-left hover:bg-accent'

type Props = {
  ledger: ReadLedger
  budgets: ReadBudget[]
  accounts: WorkspaceAccount[]
  usage: Record<string, BudgetUsage>
}

function TaskGroup({ title, count, more, children }: {
  title: string
  count: number
  more?: boolean
  children: ReactNode
}) {
  return <details className="group min-w-0">
    <summary className="flex min-h-11 cursor-pointer items-center justify-between gap-2 rounded-md px-2 font-medium hover:bg-accent">
      <span>{title}</span>
      <span className="flex items-center gap-1 font-mono tabular-nums">
        {count}{more && '+'}
        <ChevronRight className="size-4 transition-transform group-open:rotate-90" aria-hidden />
      </span>
    </summary>
    <div className="max-h-64 divide-y overflow-y-auto text-xs">{children}</div>
  </details>
}

type CardDue = { account: WorkspaceAccount; bill: CreditCardStatement }

export function HomeTasks({ ledger, accounts, budgets, usage }: Props) {
  const t = useT()
  const { token } = useAuth()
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
    loadCreditCardStatementsBatch(token, candidates, now).then(bills => {
      if (!active) return
      setIncomplete(candidates.some(account => !bills[account.id]))
      setCards(candidates.map(account => ({account, bill: bills[account.id]}))
        .filter(row => row.bill?.remainingDue > 0)
        .sort((a, b) => a.bill.cycle.daysUntilDue! - b.bill.cycle.daysUntilDue!))
    }).catch(() => { if (active) setCards(null) })
    return () => { active = false }
  }, [token, personal, accounts, refresh])

  const total = budgets.find(row => row.type === 'total' && row.enabled)
  const left = total && usage[total.id] ? total.amount - usage[total.id].used : null
  const alerts = nearingBudgets(budgets, usage)
  const hasErrors = incomplete || bank === null || cards === null || pending === null
  const loading = bank === undefined || cards === undefined || pending === undefined
  const hasTasks = !!(alerts.length || bank?.length || cards?.length || pending?.length)

  return <section className="space-y-2 rounded-xl border border-border/60 bg-card px-4 py-3 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-semibold">{t('home.ux.tasks')}</h2>
      <Link to="/app/budgets" className="flex min-h-9 items-center gap-2 text-primary hover:underline">
        {left == null ? t('nav.budgets') : <>{t('home.ux.remaining')}
          <Amount value={left} currency={ledger.currency} bold tone={left < 0 ? 'negative' : 'default'} /></>}
        <ChevronRight aria-hidden className="size-4" />
      </Link>
    </div>
    {hasErrors && <p role="alert" className="text-xs text-muted-foreground">{t('home.ux.partial')}
      <button type="button" className="ml-2 text-primary underline" onClick={reload}>{t('recon.retry')}</button>
    </p>}
    {!hasTasks && !hasErrors && <p role="status" className="text-xs text-muted-foreground">
      {t(loading ? 'common.loading' : 'home.ux.empty')}
    </p>}
    {hasTasks && <div className="grid items-start gap-x-4 gap-y-1 md:grid-cols-2">
      {bank && bank.length > 0 && <TaskGroup count={bank.length} title={t('home.ux.toReview')}>
        {bank.map(row => <Link key={row.id} className={rowStyle} to={'/app/reconciliation?statement=' + encodeURIComponent(row.id)}>
          <span className="truncate">{row.bank} · {row.period_end}</span>
          <span>{row.ledger_id ? row.processed + '/' + row.total : t('home.ux.unbound')}</span>
        </Link>)}
      </TaskGroup>}
      {cards && cards.length > 0 && <TaskGroup count={cards.length} title={t('home.ux.toPay')}>
        {cards.map(({account, bill}) => <button type="button" key={account.id} className={rowStyle}
          onClick={() => dispatchOpenDetailAccount(account, { defaultScope: 'all' })}>
          <span className="truncate">{account.name} · {formatCreditMonthDay(bill.cycle.dueDate!)}</span>
          <Amount value={bill.remainingDue} currency={account.currency || ledger.currency} tone="negative" />
        </button>)}
      </TaskGroup>}
      {alerts.length > 0 && <TaskGroup count={alerts.length} title={t('home.ux.budgets')}>
        {alerts.map(row => <Link key={row.id} className={rowStyle} to={'/app/budgets?budget=' + encodeURIComponent(row.id)}>
          <span className="truncate">{row.type === 'total' ? t('budgets.type.total') : row.category_name || t('budgets.type.category')}</span>
          <Amount value={row.amount - usage[row.id].used} currency={ledger.currency} />
        </Link>)}
      </TaskGroup>}
      {pending && pending.length > 0 && <TaskGroup count={Math.min(limit, pending.length)} more={pending.length > limit}
        title={t('home.ux.toCollect')}>
        {pending.slice(0, limit).map(row => <button type="button" key={row.id} className={rowStyle}
          onClick={() => dispatchOpenDetailTx({...row, ledger_id: id, ledger_name: ledger.ledger_name,
            created_by_user_id: row.created_by_user_id ?? null, created_by_email: row.created_by_email ?? null})}>
          <span className="truncate">{formatTransactionTime(row.happened_at, 'date')} · {row.note || row.category_name}</span>
          <Amount value={outstandingMinor(row) / 100} currency={row.currency_code || ledger.currency} />
        </button>)}
        {pending.length > limit && limit < 1999 && <button type="button" className={rowStyle}
          onClick={() => setLimit(n => Math.min(n + pageSize, 1999))}>{t('batchReimbursement.more')}</button>}
      </TaskGroup>}
    </div>}
  </section>
}
