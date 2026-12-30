import { useEffect, useId, useRef, useState } from 'react'

import type { AttachmentRef } from '@beecount/api-client'
import type {
  ReadAccount,
  WorkspaceTag,
  WorkspaceTransaction
} from '@beecount/api-client'
import {
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  useT
} from '@beecount/ui'
import {
  AccountIcon,
  TransactionList,
  creditCardAmounts,
  formatCreditCycleRange,
  formatCreditMonthDay,
  isCountedInTotal,
  type CreditCardStatement,
  useDialogAmounts
} from '@beecount/web-features'
import {
  AlertTriangle,
  Banknote,
  Calendar as CalendarIcon,
  ChevronDown,
  CreditCard,
  Info,
  Plus,
  RotateCcw
} from 'lucide-react'

import { useAuth } from '../../context/AuthContext'
import { useShowTransactionTime } from '../../hooks/useShowTransactionTime'
import { hasCreditBill } from '../../lib/creditStatementLoader'
import type { DetailTransactionActions } from '../../lib/detailTransactions'
import { dispatchOpenDetailTx, type DetailScope } from '../../lib/txDialogEvents'
import { useAmountVisibility } from '../AmountVisibility'
import { CreditPayments } from './CreditPayments'
import { CreditStatementEditor } from './CreditStatementEditor'
import { DetailScopeToggle } from './DetailScopeToggle'

type AccountWithStats = ReadAccount & {
  tx_count?: number | null
  income_total?: number | null
  expense_total?: number | null
  balance?: number | null
}

interface Props {
  onAddForDate?: (day: string) => void
  account: AccountWithStats | null
  onNewTransaction?: () => void
  scope: DetailScope
  onScopeChange: (next: DetailScope) => void
  transactions: WorkspaceTransaction[]
  transactionActions?: DetailTransactionActions
  total: number
  offset: number
  loading: boolean
  tags: WorkspaceTag[]
  creditStatement?: CreditCardStatement | null
  creditStatementLoading?: boolean
  creditStatementError?: boolean
  onRetryCreditStatement?: () => void
  onSetupCreditDates?: (account: AccountWithStats, focusField: 'billing_day' | 'payment_due_day') => void
  onClose: () => void
  onLoadMore: (accountId: string, offset: number) => void
  onPreviewAttachment?: (refs: AttachmentRef[], startIndex: number) => Promise<void>
  resolveAttachmentPreviewUrl?: (att: AttachmentRef) => Promise<string | null>
}

const formatAmount = (v: number) =>
  v.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })

/** 点账户卡片弹出的详情:顶部账户名 + 当前余额/本期应还 + 信用卡账单明细 + 交易列表(无限滚动加载)。 */
export function AccountDetailDialog({
  account,
  onNewTransaction,
  scope,
  onScopeChange,
  transactions,
  transactionActions,
  total,
  offset,
  loading,
  tags,
  creditStatement = null,
  creditStatementLoading = false,
  creditStatementError = false,
  onRetryCreditStatement,
  onSetupCreditDates,
  onClose,
  onLoadMore,
  onAddForDate,
  onPreviewAttachment,
  resolveAttachmentPreviewUrl,
}: Props) {
  const t = useT()
  const { profileMe } = useAuth()
  const [hideAmounts] = useAmountVisibility()
  const { masked, toggle } = useDialogAmounts(hideAmounts, Boolean(account))
  const noteDisplayMode = profileMe?.appearance?.note_display_mode ?? 'category'
  const showTransactionTime = useShowTransactionTime()
  const scrollArea = useRef<HTMLDivElement>(null)

  // 切换账本从最新流水开始，追加分页时保留原位置。
  useEffect(() => {
    if (scrollArea.current) scrollArea.current.scrollTop = 0
  }, [scope])

  const isCreditCard = (account?.account_type || '') === 'credit_card'
  const accountType = account?.account_type || ''
  const accountTypeKey = accountType ? `accountType.${accountType}` : ''
  const translatedType = accountTypeKey ? t(accountTypeKey) : ''
  const accountTypeLabel =
    accountType && translatedType !== accountTypeKey ? translatedType : accountType

  return (
    <Dialog open={Boolean(account)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[92dvh] max-w-[760px] flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="shrink-0 flex-row flex-wrap items-center justify-between gap-2 space-y-0 border-b border-border/60 py-2.5 pl-4 pr-12 sm:pl-5">
          <div className="flex min-w-0 items-center gap-2.5">
            {toggle}
            {account ? (
              <AccountIcon type={accountType} name={account.name} bankName={account.bank_name} brandIcon={account.brand_icon} size={28} />
            ) : null}
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              <DialogTitle className="truncate">{account?.name || ''}</DialogTitle>
              {accountTypeLabel ? (
                <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                  {accountTypeLabel}
                </span>
              ) : null}
              {account && !isCountedInTotal(account) ? (
                <span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-medium text-amber-700 dark:text-amber-300">
                  {t('accounts.excludeFromTotal.badge')}
                </span>
              ) : null}
              {account?.hidden ? (
                <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                  {t('accounts.hidden.badge')}
                </span>
              ) : null}
            </div>
          </div>
          <DetailScopeToggle value={scope} onChange={onScopeChange} className="shrink-0" />
        </DialogHeader>
        {account ? (
          <>
            {/* 摘要与流水共用滚动区，展开明细也不会挤走记账入口。 */}
            <div key={account.id} ref={scrollArea} className="min-h-0 overflow-y-auto overscroll-contain [overflow-wrap:anywhere]">
              {isCreditCard ? (
                <CreditCardStatementHero
                  account={account}
                  masked={masked}
                  onAddForDate={onAddForDate}
                  statement={creditStatement}
                  statementLoading={creditStatementLoading}
                  statementError={creditStatementError}
                  onRetry={onRetryCreditStatement}
                  onSetupCreditDates={onSetupCreditDates}
                  t={t}
                />
              ) : (
                <AccountStatsHeader masked={masked} account={account} t={t} />
              )}
              {!isCreditCard || !creditStatement || !hasCreditBill(creditStatement) ? (
                <AccountCardInfo masked={masked} account={account} t={t} />
              ) : null}
              <div className="bg-background">
                <TransactionList
                  onAddForDate={onAddForDate}
                  dayCards={{ currency: account.currency }}
                  items={transactions}
                  tags={tags}
                  variant="compact"
                  {...transactionActions}
                  hideAmounts={masked}
                  onSelect={(row) => dispatchOpenDetailTx(row as WorkspaceTransaction)}
                  loading={loading}
                  hasMore={transactions.length < total}
                  onLoadMore={() => {
                    if (!loading) onLoadMore(account.id, offset)
                  }}
                  onPreviewAttachment={onPreviewAttachment as never}
                  resolveAttachmentPreviewUrl={resolveAttachmentPreviewUrl as never}
                  emptyTitle={t('transactions.empty.forAccount.title')}
                  showLedger={scope === 'all'}
                  noteDisplayMode={noteDisplayMode}
                  showTransactionTime={showTransactionTime}
                  currentAccountId={account.id}
                />
              </div>
            </div>
            <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border/60 px-4 py-2 sm:px-5">
              {onNewTransaction && !account.hidden ? (
                <Button type="button" size="sm" className="mr-auto gap-1" onClick={onNewTransaction}>
                  <Plus size={15} aria-hidden />{t('accounts.button.record')}
                </Button>
              ) : null}
              <a href={`/app/reconciliation?account=${encodeURIComponent(account.id)}`}
                className="text-xs font-medium text-primary hover:underline">
                {t('nav.reconciliation')} →
              </a>
            </footer>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}

function CreditCardStatementHero({
  onAddForDate,
  masked,
  account,
  statement,
  statementLoading,
  statementError,
  onRetry,
  onSetupCreditDates,
  t,
}: {
  masked: boolean
  account: AccountWithStats
  onAddForDate?: (day: string) => void
  statement: CreditCardStatement | null
  statementLoading: boolean
  statementError: boolean
  onRetry?: () => void
  onSetupCreditDates?: (account: AccountWithStats, focusField: 'billing_day' | 'payment_due_day') => void
  t: (key: string, params?: Record<string, string | number>) => string
}) {
  const [breakdownOpen, setBreakdownOpen] = useState(false)
  const breakdownId = useId()
  const fmtAmount = masked ? () => '••••••' : formatAmount
  const hasServerStats = typeof account.balance === 'number'
  const balance = hasServerStats ? account.balance! : account.initial_balance ?? 0
  const amounts = creditCardAmounts(balance, account.credit_limit)
  const currency = account.currency || ''
  const hasBillingDay =
    typeof account.billing_day === 'number' &&
    Number.isInteger(account.billing_day) &&
    account.billing_day >= 1 &&
    account.billing_day <= 31
  const hasPaymentDueDay =
    typeof account.payment_due_day === 'number' &&
    Number.isInteger(account.payment_due_day) &&
    account.payment_due_day >= 1 &&
    account.payment_due_day <= 31

  const renderMissingDateBanner = (kind: 'billing' | 'payment_due') => {
    const isBilling = kind === 'billing'
    const title = isBilling
      ? !hasPaymentDueDay
        ? t('accounts.credit.statement.missingBothDatesBannerTitle')
        : t('accounts.credit.statement.missingBillingDayBannerTitle')
      : t('accounts.credit.statement.missingPaymentDueDayBannerTitle')
    const desc = isBilling
      ? t('accounts.credit.statement.missingBillingDayBannerDesc')
      : t('accounts.credit.statement.missingPaymentDueDayBannerDesc')
    const actionLabel = isBilling
      ? t('accounts.credit.statement.goSetBillingDay')
      : t('accounts.credit.statement.goSetPaymentDueDay')
    return (
      <div
        role="alert"
        className="mt-3 flex flex-col gap-2.5 rounded-xl border border-amber-500/50 bg-amber-500/15 px-3.5 py-3 text-left sm:flex-row sm:items-center sm:justify-between"
      >
        <div className="flex items-start gap-2.5">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <div className="min-w-0 space-y-0.5">
            <div className="text-xs font-semibold text-amber-900 dark:text-amber-200">
              {title}
            </div>
            <div className="text-[11px] leading-relaxed text-amber-800/90 dark:text-amber-300/90">
              {desc}
            </div>
          </div>
        </div>
        {onSetupCreditDates ? (
          <button
            type="button"
            onClick={() =>
              onSetupCreditDates(account, isBilling ? 'billing_day' : 'payment_due_day')
            }
            className="shrink-0 self-start rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-semibold text-amber-950 shadow-sm transition-colors hover:bg-amber-400 sm:self-center"
          >
            {actionLabel}
          </button>
        ) : null}
      </div>
    )
  }

  const editor = !masked && statement ? (
    <CreditStatementEditor key={statement.cycle.statementDate.getTime() + ':' + statement.rule}
      statement={statement} currency={currency} refresh={onRetry} />
  ) : null
  if (!statement || !hasCreditBill(statement)) {
    return (
      <div className="border-b border-border/60 bg-muted/20 px-6 py-4 text-center">
        <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
          {t(amounts.overpayment > 0 ? 'accounts.credit.overpayment' : 'accounts.bankcard.currentOwed')}
        </div>
        <div className={`mt-0.5 font-mono text-xl font-bold tabular-nums ${masked ? '' : 'text-expense'}`}>
          {fmtAmount(amounts.overpayment > 0 ? amounts.overpayment : amounts.debt)} {currency}
        </div>
        {statementLoading ? (
          <div className="mt-1.5 text-xs text-muted-foreground">
            {t('accounts.credit.statement.loading')}
          </div>
        ) : statementError ? (
          <div className="mt-1.5 inline-flex items-center gap-2 rounded-md bg-destructive/10 px-2.5 py-1 text-xs text-destructive">
            <span>{t('accounts.credit.statement.loadFailed')}</span>
            {onRetry ? (
              <button
                type="button"
                onClick={onRetry}
                className="inline-flex items-center gap-1 font-medium underline underline-offset-2"
              >
                <RotateCcw className="h-3 w-3" />
                {t('accounts.credit.statement.retry')}
              </button>
            ) : null}
          </div>
        ) : !hasBillingDay ? (
          renderMissingDateBanner('billing')
        ) : (
          <>
            <div className="mt-1.5 text-xs text-muted-foreground">
              {t('accounts.credit.statement.noHistoryHint')}
            </div>
            {editor}
            {!hasPaymentDueDay ? renderMissingDateBanner('payment_due') : null}
          </>
        )}
      </div>
    )
  }

  const cycleRange = formatCreditCycleRange(statement.cycle)
  const daysUntilDue = statement.cycle.daysUntilDue
  const dueUrgent = daysUntilDue !== null && daysUntilDue <= 3 && !statement.isPaidOff
  const ruleLabel =
    statement.rule === 'current_cycle'
      ? t('accounts.credit.billingDayRule.currentCycleShort')
      : t('accounts.credit.billingDayRule.nextCycleShort')

  return (
    <div className="border-b border-border/60 bg-muted/20 px-4 py-3 sm:px-5">
      <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:gap-x-6">
        <div className="contents sm:block">
          <div className="flex flex-wrap items-center gap-2 text-[11px] uppercase tracking-wider text-muted-foreground">
            <span>{t(statement.decision?.amount_minor != null ? 'accounts.credit.actual.remaining' : 'accounts.credit.allocation.remaining')}</span>
            {statement.isPaidOff ? (
              <span className="rounded-full bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-600 dark:text-emerald-400">
                {t(statement.decision?.confirmed_paid ? 'accounts.credit.actual.confirmed' : 'accounts.credit.statement.paidOff')}
              </span>
            ) : null}
          </div>
          <div
            className={`col-span-2 mt-0.5 font-mono text-xl font-bold tabular-nums ${
              masked ? '' : statement.isPaidOff ? 'text-emerald-600 dark:text-emerald-400' : 'text-expense'
            }`}
          >
            {fmtAmount(statement.remainingDue)} {currency}
          </div>
        </div>
        <div className="col-span-2 mt-2 sm:col-span-1 sm:mt-0">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
            <span className="tabular-nums text-muted-foreground">
              {t('accounts.credit.statement.billedRange', { range: cycleRange })}
            </span>
            {statement.cycle.dueDate && daysUntilDue !== null ? (
              <span
                className={`rounded-full px-2.5 py-0.5 font-medium tabular-nums ${
                  dueUrgent
                    ? 'border border-destructive/40 bg-destructive/10 text-destructive'
                    : 'border border-border/60 bg-background/80 text-foreground/85'
                }`}
              >
                {t('accounts.credit.statement.dueDateShort', {
                  date: formatCreditMonthDay(statement.cycle.dueDate),
                })}
                {!statement.isPaidOff && <> · {daysUntilDue < 0
                  ? t('accounts.credit.allocation.overdue', { days: -daysUntilDue })
                  : daysUntilDue === 0
                    ? t('accounts.credit.statement.dueToday')
                    : t('accounts.credit.statement.daysLeft', { days: daysUntilDue })}</>}
              </span>
            ) : null}
          </div>
          <p className="mt-1 text-xs tabular-nums text-muted-foreground">
            {statement.decision?.amount_minor == null && <>{t('accounts.credit.actual.estimate')} · </>}
            {t(statement.decision?.amount_minor != null ? 'accounts.credit.actual.amounts' : 'accounts.credit.allocation.amounts', {
              billed: fmtAmount(statement.statementDue), paid: fmtAmount(statement.appliedPayment),
            })} {currency}
          </p>
        </div>
        <button
          type="button"
          onClick={() => setBreakdownOpen((open) => !open)}
          aria-controls={breakdownId}
          aria-expanded={breakdownOpen}
          className="col-start-2 row-start-1 inline-flex items-center justify-self-end gap-1 rounded-lg p-1 text-xs font-medium text-primary hover:bg-muted sm:col-start-3 sm:p-2"
        >
          <span>
            {breakdownOpen
              ? t('accounts.credit.statement.collapseBreakdown')
              : t('accounts.credit.statement.expandBreakdown')}
          </span>
          <ChevronDown
            className={`h-3.5 w-3.5 transition-transform ${breakdownOpen ? 'rotate-180' : ''}`}
          />
        </button>
      </div>
      {editor}
      {!hasPaymentDueDay ? renderMissingDateBanner('payment_due') : null}

      <div id={breakdownId} hidden={!breakdownOpen}>
        <div className="mt-3 border-t border-border/60 pt-3 text-center text-xs text-muted-foreground">
          {ruleLabel}
          {statement.ruleSource === 'default'
            ? ` (${t('accounts.credit.billingDayRule.defaultTag')})`
            : ''}
          {statement.excessPayment > 0 && <p className="mt-1 text-xs text-muted-foreground">
            {t('accounts.credit.allocation.excess', { amount: fmtAmount(statement.excessPayment) })} {currency}
          </p>}
          {!masked && <CreditPayments onAddForDate={onAddForDate} statement={statement} currency={currency} refresh={onRetry} />}
        </div>
        <AccountCardInfo masked={masked} account={account} t={t} />
        <div className="mt-3 rounded-xl border border-border/60 bg-background/80 p-3.5 text-xs">
          <div className="space-y-2">
            {/* 1. 上期结转 / 期初溢缴款 */}
            {statement.openingOverpayment > 0.005 ? (
              <StatementBreakdownRow
                label={t('accounts.credit.statement.openingOverpayment')}
                value={`-${fmtAmount(statement.openingOverpayment)}`}
                tone={masked ? 'default' : 'positive'}
              />
            ) : (
              <StatementBreakdownRow
                label={t('accounts.credit.statement.carryover')}
                value={fmtAmount(statement.carryoverDebt)}
              />
            )}

            {/* 2. 本期消费（含取现/转出单独标注） */}
            <div>
              <StatementBreakdownRow
                label={t('accounts.credit.statement.cycleExpense')}
                value={`+${fmtAmount(statement.cycleExpense)}`}
                tone={masked ? 'default' : 'negative'}
              />
              {statement.hasCashOut ? (
                <div className="mt-1 flex items-center justify-between gap-2 pl-3 text-[11px] text-amber-700 dark:text-amber-400">
                  <div className="flex items-center gap-1.5">
                    <span>{t('accounts.credit.statement.cashOutSublabel')}</span>
                    <span className="rounded bg-amber-500/15 px-1.5 py-[1px] text-[10px] font-medium text-amber-700 dark:text-amber-300">
                      {t('accounts.credit.statement.cashOutBadge')}
                    </span>
                  </div>
                  <span className="font-mono tabular-nums">
                    {fmtAmount(statement.cashOutExpense)}
                  </span>
                </div>
              ) : null}
            </div>

            {/* 3. 本期退款 */}
            <StatementBreakdownRow
              label={t('accounts.credit.statement.cycleRefund')}
              value={statement.refund > 0.005 ? `-${fmtAmount(statement.refund)}` : fmtAmount(0)}
              tone={masked ? 'default' : 'muted'}
            />

            {/* 4. 周期内还款 */}
            <StatementBreakdownRow
              label={t('accounts.credit.statement.cycleRepayment')}
              value={statement.repayment > 0.005 ? `-${fmtAmount(statement.repayment)}` : fmtAmount(0)}
              tone={masked || statement.repayment > 0.005 ? 'default' : 'muted'}
            />

            {/* 合计 */}
            <div className="border-t border-border/60 pt-2">
              {statement.hasHistory && <StatementBreakdownRow
                label={t('accounts.credit.actual.estimate')}
                value={`${fmtAmount(statement.estimatedDue)} ${currency}`.trim()}
                bold={statement.decision?.amount_minor == null}
              />}
              {statement.decision?.amount_minor != null && <StatementBreakdownRow
                label={t('accounts.credit.actual.actual')}
                value={`${fmtAmount(statement.statementDue)} ${currency}`.trim()}
                bold
              />}
            </div>
          </div>

          {/* 次级对账行：未出账消费 + 当前总欠款 */}
          <div className="mt-2.5 space-y-1.5 rounded-lg bg-muted/40 px-2.5 py-2 text-[11px]">
            <div className="flex items-center justify-between gap-2 text-muted-foreground">
              <span>{t('accounts.credit.statement.unbilledExpense')}</span>
              <span className={`font-mono tabular-nums ${!masked && statement.unbilledExpense > 0.005 ? 'text-expense' : 'text-foreground/85'}`}>
                {statement.unbilledExpense > 0.005
                  ? fmtAmount(statement.unbilledExpense)
                  : t('accounts.credit.statement.noUnbilled')}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2 text-muted-foreground">
              <span>
                {amounts.overpayment > 0
                  ? t('accounts.credit.overpayment')
                  : t('accounts.credit.statement.totalDebt')}
              </span>
              <span className="font-mono tabular-nums text-foreground/85">
                {fmtAmount(amounts.overpayment > 0 ? amounts.overpayment : amounts.debt)} {currency}
              </span>
            </div>
          </div>

          {statement.truncated ? (
            <div className="mt-2 rounded-md bg-amber-500/10 px-2.5 py-1.5 text-[11px] text-amber-700 dark:text-amber-400">
              {t('accounts.credit.statement.truncatedWarn')}
            </div>
          ) : null}

          {/* 口径与差异说明（明确注明 Web workspace 含全部 member 账本 vs App 排除非 owner 共享账本） */}
          <div className="mt-2.5 flex items-start gap-1.5 text-[11px] leading-relaxed text-muted-foreground">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span>{t('accounts.credit.statement.scopeFootnote')}</span>
          </div>
        </div>
      </div>
    </div>
  )
}

function StatementBreakdownRow({
  label,
  value,
  bold = false,
  tone = 'default',
}: {
  label: string
  value: string
  bold?: boolean
  tone?: 'default' | 'positive' | 'negative' | 'muted'
}) {
  const toneClass =
    tone === 'positive'
      ? 'text-income'
      : tone === 'negative'
        ? 'text-expense'
        : tone === 'muted'
          ? 'text-muted-foreground'
          : 'text-foreground'
  return (
    <div className="flex items-center justify-between gap-2">
      <span className={bold ? 'font-semibold text-foreground' : 'text-muted-foreground'}>
        {label}
      </span>
      <span className={`font-mono tabular-nums ${bold ? 'font-semibold' : ''} ${toneClass}`}>
        {value}
      </span>
    </div>
  )
}

function AccountStatsHeader({
  masked,
  account,
  t,
}: {
  masked: boolean
  account: AccountWithStats
  t: (key: string) => string
}) {
  const fmtAmount = masked ? () => '••••••' : formatAmount
  const hasServerStats = typeof account.balance === 'number'
  const balance = hasServerStats ? account.balance! : account.initial_balance ?? 0
  const isLoan = (account.account_type || '') === 'loan'
  const isLoanOverpayment = isLoan && balance > 0
  const primaryLabel = isLoan
    ? t(isLoanOverpayment ? 'accounts.loan.overpayment' : 'accounts.bankcard.currentOwed')
    : t('detail.stats.currentBalance')
  const primaryValue = isLoan ? Math.abs(balance) : balance
  const primaryTone = isLoan
    ? isLoanOverpayment
      ? 'text-income'
      : balance < 0
        ? 'text-expense'
        : 'text-foreground'
    : balance >= 0
      ? 'text-foreground'
      : 'text-expense'

  return (
    <div className="border-b border-border/60 bg-muted/20">
      <div className="grid grid-cols-3 gap-3 px-6 py-4 text-center">
        <div>
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
            {primaryLabel}
          </div>
          <div className={`mt-0.5 font-mono text-base font-bold tabular-nums ${masked ? '' : primaryTone}`}>
            {fmtAmount(primaryValue)}
          </div>
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
            {t('detail.stats.accumIncome')}
          </div>
          <div className={`mt-0.5 font-mono text-base font-bold tabular-nums ${masked ? '' : 'text-income'}`}>
            {fmtAmount(account.income_total ?? 0)}
          </div>
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">
            {t('detail.stats.accumExpense')}
          </div>
          <div className={`mt-0.5 font-mono text-base font-bold tabular-nums ${masked ? '' : 'text-expense'}`}>
            {fmtAmount(account.expense_total ?? 0)}
          </div>
        </div>
      </div>
      {isLoanOverpayment ? (
        <div className="flex items-start gap-1.5 border-t border-border/40 bg-emerald-500/10 px-6 py-2 text-[11px] text-emerald-700 dark:text-emerald-300">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{t('accounts.loan.overpaymentHint')}</span>
        </div>
      ) : null}
    </div>
  )
}

/**
 * 信用卡 / 银行卡专属信息卡片。
 *
 * 展示规则:
 *   - bank_card: 银行 + 卡号末 4 位(2 项中只要任一有值就显示)
 *   - credit_card: 信用额度 + 估算可用 + 已用进度条 + 账单日 + 还款日 + 倒计时
 *   - 其它账户类型(cash / alipay / etc):整块不渲染
 */
function AccountCardInfo({
  masked,
  account,
  t,
}: {
  masked: boolean
  account: AccountWithStats
  t: (key: string, params?: Record<string, string | number>) => string
}) {
  const fmtAmount = masked ? () => '••••••' : formatAmount
  const accountType = account.account_type || ''
  const isCreditCard = accountType === 'credit_card'
  const isBankOrCredit = isCreditCard || accountType === 'bank_card'
  if (!isBankOrCredit) return null

  const bankName = account.bank_name?.trim() || ''
  const cardLastFour = account.card_last_four?.trim() || ''
  const creditLimit = isCreditCard ? account.credit_limit : null
  const billingDay = isCreditCard ? account.billing_day : null
  const paymentDueDay = isCreditCard ? account.payment_due_day : null

  const balance = account.balance ?? account.initial_balance ?? 0
  const ccAmounts = creditCardAmounts(balance, creditLimit)
  const remaining = ccAmounts.estimatedAvailable
  const usedRatio =
    creditLimit !== null && creditLimit !== undefined && creditLimit > 0
      ? Math.min(100, Math.max(0, (ccAmounts.debt / creditLimit) * 100))
      : null

  const showBankHeader = Boolean(bankName || cardLastFour)
  const hasCreditMetrics =
    isCreditCard &&
    ((creditLimit !== null && creditLimit !== undefined) || Boolean(billingDay) || Boolean(paymentDueDay))

  if (!showBankHeader && !hasCreditMetrics) {
    return null
  }

  return (
    <div className="border-b border-border/60 bg-muted/10 px-6 py-3">
      {showBankHeader ? (
        <div className="flex items-center gap-2 text-sm">
          {isCreditCard ? (
            <CreditCard className="h-4 w-4 text-muted-foreground" />
          ) : (
            <Banknote className="h-4 w-4 text-muted-foreground" />
          )}
          <span className="font-medium">{bankName || t('detail.account.bankUnknown')}</span>
          {cardLastFour ? (
            <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
              •••• {cardLastFour}
            </span>
          ) : null}
        </div>
      ) : null}

      {hasCreditMetrics ? (
        <div className={`${showBankHeader ? 'mt-2' : ''} space-y-2`}>
          <div className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-3">
            {creditLimit !== null && creditLimit !== undefined ? (
              <CardInfoItem
                label={t('detail.account.creditLimit')}
                value={fmtAmount(creditLimit)}
                hint={
                  remaining !== null
                    ? t('accounts.credit.estimateHint') + ' ' + t('detail.account.remaining', { value: fmtAmount(remaining) })
                    : undefined
                }
              />
            ) : null}
            {billingDay ? (
              <CardInfoItem
                label={t('detail.account.billingDay')}
                value={t('detail.account.dayOfMonth', { day: billingDay })}
                hint={t('detail.account.daysUntil', { days: daysUntilDay(billingDay) })}
              />
            ) : null}
            {paymentDueDay ? (
              <CardInfoItem
                label={t('detail.account.paymentDueDay')}
                value={t('detail.account.dayOfMonth', { day: paymentDueDay })}
                hint={t('detail.account.daysUntil', { days: daysUntilDay(paymentDueDay) })}
                urgent={daysUntilDay(paymentDueDay) <= 3}
              />
            ) : null}
          </div>
          {!masked && usedRatio !== null ? (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[10px] text-muted-foreground">
                <span>{t('accounts.credit.statement.usedPct', { pct: usedRatio.toFixed(1) })}</span>
                {remaining !== null ? (
                  <span className="font-mono tabular-nums">
                    {t('detail.account.remaining', { value: fmtAmount(remaining) })}
                  </span>
                ) : null}
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                <div
                  className={`h-full rounded-full transition-all ${
                    usedRatio >= 85 ? 'bg-destructive' : usedRatio >= 60 ? 'bg-amber-500' : 'bg-primary'
                  }`}
                  style={{ width: `${usedRatio}%` }}
                />
              </div>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

function CardInfoItem({
  label,
  value,
  hint,
  urgent,
}: {
  label: string
  value: string
  hint?: string
  urgent?: boolean
}) {
  return (
    <div>
      <div className="flex items-center gap-1 text-[10px] uppercase tracking-wider text-muted-foreground">
        <CalendarIcon className="h-3 w-3" />
        <span>{label}</span>
      </div>
      <div className="mt-0.5 text-sm font-medium tabular-nums">{value}</div>
      {hint ? (
        <div
          className={`text-[10px] tabular-nums ${
            urgent ? 'text-expense font-semibold' : 'text-muted-foreground'
          }`}
        >
          {hint}
        </div>
      ) : null}
    </div>
  )
}

/**
 * 今天到目标日号还有多少天。
 *   - 今天 ≤ 目标 → 本月内,直接差值
 *   - 今天 > 目标 → 跨月,本月剩余 + 目标日号
 *
 * 目标日号超过当月最大天数(比如 31 号但 2 月)按当月最后一天兜底,跟
 * mobile 端 AccountDetailPage 算法对齐。
 */
function daysUntilDay(targetDay: number): number {
  if (!Number.isFinite(targetDay) || targetDay < 1 || targetDay > 31) return 0
  const now = new Date()
  const today = now.getDate()
  if (today <= targetDay) {
    const lastDayThisMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()
    const effective = Math.min(targetDay, lastDayThisMonth)
    return effective - today
  }
  const lastDayThisMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()
  const lastDayNextMonth = new Date(now.getFullYear(), now.getMonth() + 2, 0).getDate()
  const effective = Math.min(targetDay, lastDayNextMonth)
  return (lastDayThisMonth - today) + effective
}
