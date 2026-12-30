import { transactionAmountClass } from '@beecount/web-features'
import { useState, type FormEvent } from 'react'
import { ApiError, changeRecurringRule } from '@beecount/api-client'
import {
  Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input,
  useLocale, useToast,
} from '@beecount/ui'
import { useAuth } from '../context/AuthContext'
import { useRecurringRules } from '../context/RecurringContext'
import { useSharedLedgerResources } from '../context/SharedLedgerResourcesContext'
import { useNotifyTransactionChange } from '../context/SyncSocketContext'
import { localizeError } from '../i18n/errors'
import { noticeId, occurrenceChange, type RecurringNotice } from '../lib/recurringNotices'
import { perPeriodAmount, recurringFormCurrency } from '../lib/recurringPresentation'

type Review = { notice: RecurringNotice; post: boolean }

export function RecurringNotices({ ledger, currency, hidden = false }: {
  ledger: string
  currency: string
  hidden?: boolean
}) {
  const { locale, t } = useLocale()
  const { token } = useAuth()
  const { notices, refresh } = useRecurringRules()
  const { bundle } = useSharedLedgerResources(ledger)
  const notifyChange = useNotifyTransactionChange()
  const toast = useToast()
  const [review, setReview] = useState<Review>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  function currencyFor({ row: { data }, kind }: RecurringNotice) {
    if (kind === 'posted' && data.posted_notice_currency) return data.posted_notice_currency
    return recurringFormCurrency(data.rule.transaction, currency, bundle?.accounts ?? [])
  }
  function amountFor(notice: RecurringNotice) {
    const data = notice.row.data
    const tx = data.rule.transaction
    const amount = notice.kind === 'posted' ? data.posted_notice_amount ?? tx.amount : tx.amount
    const code = currencyFor(notice)
    return perPeriodAmount({ ...tx, amount, currency: code }, currency, locale, code || undefined).original
  }
  function dateFor({ row, dueAt }: RecurringNotice) {
    return new Intl.DateTimeFormat(locale, {
      dateStyle: 'medium', timeZone: row.data.rule.time_zone,
      ...(row.data.rule.starts_at.length > 10 && {timeStyle: 'short'}),
    }).format(new Date(dueAt))
  }
  async function act({ notice, post }: Review, amount?: number) {
    if (busy || (post && !(amount && Number.isFinite(amount) && amount > 0))) return
    setBusy(true)
    setError('')
    try {
      const result = await changeRecurringRule(token, ledger, occurrenceChange(notice, post ? amount : undefined))
      if (!['active', 'paused', 'completed'].includes(result.status)) throw new Error(t('recurring.conflict'))
      setReview(undefined)
      // A successful confirmation needs to invalidate totals, recent transactions and budgets too.
      if (post) notifyChange(ledger)
      else await refresh()
    } catch (e) {
      const conflict = e instanceof ApiError && [403,404,409].includes(e.status)
      const message = conflict ? t('recurring.conflict') : localizeError(e, t)
      if (!review || conflict) {
        setReview(undefined)
        toast.error(message)
      } else setError(message)
      await refresh()
    } finally {
      setBusy(false)
    }
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (review) void act(review, Number(new FormData(e.currentTarget).get('amount')))
  }
  return <>
    {notices.map(notice => {
      const { row, kind } = notice
      const rule = row.data.rule
      const info = kind === 'posted' || kind === 'remind'
      return <div key={noticeId(notice)} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3">
        <div className="min-w-0 flex-1 basis-44">
          <div className="flex flex-wrap items-baseline gap-x-2 text-sm font-medium">
            <span className="max-w-full break-words">{rule.name}</span>
            <span className={`tabular-nums ${transactionAmountClass(rule.transaction, hidden)}`}>{hidden ? '••••••' : amountFor(notice)}</span>
          </div>
          <div className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
            <span className={kind === 'confirm' ? 'font-medium text-amber-700 dark:text-amber-300' : ''}>
              {t('recurring.notice.' + kind)}
            </span>
            {' · '}<time dateTime={notice.dueAt}>{dateFor(notice)}</time>
            {kind === 'upcoming' && ' · ' + t('recurring.mode.' + (rule.execution_mode ?? 'auto'))}
          </div>
        </div>
        <div className="ml-auto flex items-center gap-1">
          {info ? <Button size="sm" variant="outline" disabled={busy} onClick={() => void act({notice, post:false})}>
            {t(kind === 'posted' ? 'recurring.dismiss' : 'recurring.markDone')}
          </Button> : <>
            <Button size="sm" variant="ghost" disabled={busy}
              onClick={() => {setError(''); setReview({notice, post:false})}}>{t('recurring.skip')}</Button>
            {kind === 'confirm' && <Button size="sm" disabled={busy}
              onClick={() => {setError(''); setReview({notice, post:true})}}>{t('recurring.post')}</Button>}
          </>}
        </div>
      </div>
    })}
    <Dialog open={!!review} onOpenChange={open => {if (!open && !busy) setReview(undefined)}}>
      {review && <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle className="break-words">{review.notice.row.data.rule.name}</DialogTitle>
          <DialogDescription>{dateFor(review.notice)} · {t(review.post ? 'recurring.amountHint' : 'recurring.skipHint')}</DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          {review.post && <label className="grid gap-1.5 text-sm font-medium">
            {t('recurring.amount')} {currencyFor(review.notice)}
            <Input type="number" className={transactionAmountClass(review.notice.row.data.rule.transaction)} name="amount" required step="any" min="0.00000001"
              defaultValue={review.notice.row.data.rule.transaction.amount} readOnly={busy}/>
          </label>}
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={busy} onClick={() => setReview(undefined)}>{t('common.cancel')}</Button>
            <Button type="submit" disabled={busy}>{t(review.post ? 'recurring.post' : 'recurring.skip')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>}
    </Dialog>
  </>
}
