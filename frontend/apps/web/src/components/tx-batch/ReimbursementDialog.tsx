import { useDialogAmounts } from './useDialogAmounts'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ApiError, fetchReadAccounts, fetchReadTransactions, reimburseTransactions,
  type ReadAccount, type ReadLedger, type ReadTransaction,
} from '@beecount/api-client'
import {
  Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader,
  DialogTitle, useLocale, useT,
} from '@beecount/ui'
import { Amount, isoToDatetimeLocal, resolveCurrencyFields, TRANSACTION_TIME_MIN_LOCAL } from '@beecount/web-features'
import { useAuth } from '../../context/AuthContext'
import { useSharedLedgerResources } from '../../context/SharedLedgerResourcesContext'
import { localizeError } from '../../i18n/errors'
import { bundleToReadResources, filterTransactionAccounts, isSharedEditorLedger } from '../../lib/shared-ledger-mappers'
import { makeAllocations, maxBatchSize, outstandingMinor } from '../../lib/reimbursementBatch'
import { lastReimbursementAccountId, rememberReimbursementAccount } from '../../lib/settlementDefaults'

const pageSize = 100
const selectClass = 'h-9 min-w-0 w-full truncate rounded-md border bg-background px-2 text-sm font-normal'

type Props = {
  hideAmounts: boolean
  ledgers: ReadLedger[]
  activeId: string
  initialSelection?: ReadTransaction[]
  onClose: () => void
  onSaved: (count: number, ledgerId: string) => void
}

export function ReimbursementDialog(props: Props) {
  const [id, setId] = useState(props.activeId)
  const [generation, setGeneration] = useState(0)
  const ledger = props.ledgers.find(l => l.ledger_id === id) ?? props.ledgers[0]
  if (!ledger) return null
  return <BatchForm key={ledger.ledger_id + ':' + generation} {...props} ledger={ledger}
    initialSelection={!generation && ledger.ledger_id === props.activeId ? props.initialSelection : undefined}
    onSelect={setId} onRefresh={() => setGeneration(n => n + 1)} />
}

function BatchForm({ hideAmounts, ledgers, ledger, onClose, onSaved, onSelect, onRefresh, initialSelection }: Props & {
  ledger: ReadLedger
  onSelect: (id: string) => void
  onRefresh: () => void
}) {
  const t = useT()
  const { masked, toggle: toggleAmounts } = useDialogAmounts(hideAmounts)
  const { locale } = useLocale()
  const { token, sessionUserId } = useAuth()
  const book = ledger.ledger_id
  const base = ledger.currency || 'CNY'
  const shared = isSharedEditorLedger(ledger)
  const { bundle, isLoading } = useSharedLedgerResources(shared ? book : null)
  const [own, setOwn] = useState<ReadAccount[]>([])
  // Keep the selected snapshots, including revision guards. Fresh rows may add
  // options but never silently replace an amount that the user already selected.
  const [rows, setRows] = useState<ReadTransaction[]>(() => initialSelection || [])
  const [offset, setOffset] = useState(0)
  const [loading, setLoading] = useState(true)
  const [more, setMore] = useState(false)
  const [amounts, setAmounts] = useState(() => new Map<string, string>(
    initialSelection?.map(row => [row.id, '']),
  ))
  const [chosenAccountId, setChosenAccountId] = useState<string>()
  const [time, setTime] = useState(() => isoToDatetimeLocal(new Date().toISOString()))
  const [review, setReview] = useState(false)
  const [error, setError] = useState('')
  const [stale, setStale] = useState(false)
  const [saving, setSaving] = useState(false)
  const busy = useRef(false)
  const attempt = useRef<{ fingerprint: string; id: string }>()
  const date = useMemo(() => new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }), [locale])

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError('')
    Promise.all([
      fetchReadTransactions(token, book, { reimbursement: 'pending', offset, limit: pageSize + 1, signal: controller.signal }),
      !offset && !shared ? fetchReadAccounts(token, book) : null
    ]).then(([page, accounts]) => {
      if (controller.signal.aborted) return
      if (accounts) setOwn(accounts)
      setMore(page.length > pageSize)
      setRows(old => {
        const all = new Map(old.map(row => [row.id, row]))
        for (const row of page.slice(0, pageSize)) {
          if (row.ledger_id === book && row.tx_type === 'expense' && row.financial_details?.reimbursable &&
            !row.financial_details.reimbursement_closed && outstandingMinor(row) > 0 && !all.has(row.id)) all.set(row.id, row)
        }
        return [...all.values()]
      })
    }).catch(err => {
      if (!controller.signal.aborted) {
        setError(localizeError(err, t))
        setStale(true)
      }
    }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [token, book, offset, shared, t])

  const selected = rows.filter(row => amounts.has(row.id))
  const currency = ((selected[0] ?? rows[0])?.currency_code || base).toUpperCase()
  const sameCurrency = rows.filter(row => (row.currency_code || base).toUpperCase() === currency)
  const allSelected = amounts.size >= Math.min(sameCurrency.length, maxBatchSize)
  const accounts = filterTransactionAccounts({
    accounts: shared ? bundleToReadResources(bundle).accounts : own, currency, isSharedEditor: shared,
  }).filter(a => !a.hidden && a.id && a.name?.trim())
  const rememberedAccountId = useMemo(() => lastReimbursementAccountId(sessionUserId, book, currency),
    [sessionUserId, book, currency])
  // Loading or refreshing options must respect an explicit choice, including clearing it.
  const account = accounts.find(a => a.id === (chosenAccountId ?? rememberedAccountId))
  const plan = makeAllocations(selected, amounts)
  const shown = review ? selected : rows
  const compatible = (row: ReadTransaction) => !amounts.size || (row.currency_code || base).toUpperCase() === currency
  const at = new Date(time)
  const validTime = time >= TRANSACTION_TIME_MIN_LOCAL && at.getTime() <= Date.now()
  const extra = plan?.allocations.some(item => item.amount_minor > item.remaining_minor)

  function toggle(row: ReadTransaction) {
    const next = new Map(amounts)
    if (!next.delete(row.id)) next.set(row.id, '')
    if (!next.size) setChosenAccountId(undefined)
    setAmounts(next)
  }

  async function save() {
    if (!account || !validTime || !plan || selected.length < 2 || busy.current || stale) return
    busy.current = true
    setSaving(true)
    setError('')
    try {
      const conversion = await resolveCurrencyFields({ token, ledgerBase: base, currency, amount: 1 })
        .catch(() => { throw new Error(t('transactions.error.rateMissing')) })
      const payload = {
        base_change_id: selected[0].last_change_id, account_id: account.id, account_name: account.name, currency,
        exchange_rate: conversion?.native_amount, happened_at: at.toISOString(), allocations: plan.allocations,
      }
      const fingerprint = JSON.stringify(payload)
      if (attempt.current?.fingerprint !== fingerprint) {
        const id = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-')
        attempt.current = { fingerprint, id }
      }
      await reimburseTransactions(token, book, payload, attempt.current.id)
      rememberReimbursementAccount(sessionUserId, book, currency, account.id)
      onSaved(selected.length, book)
    } catch (err) {
      const changed = err instanceof ApiError && err.status === 409
      setStale(changed)
      setError(changed ? t('batchReimbursement.changed') : localizeError(err, t))
    } finally {
      busy.current = false
      setSaving(false)
    }
  }

  return (
    <Dialog open onOpenChange={next => { if (!next && !busy.current) onClose() }}>
      <DialogContent showCloseButton={!saving} className="flex max-h-[92dvh] max-w-xl flex-col gap-3 overflow-hidden p-4 sm:p-5">
        <DialogHeader className="pr-5">
          <div className="flex items-center gap-2"><DialogTitle>{t(review ? 'batchReimbursement.review' : 'batchReimbursement.title')}</DialogTitle>{toggleAmounts}</div>
          <DialogDescription>{t(review ? 'batchReimbursement.adjust' : 'batchReimbursement.hint')}</DialogDescription>
        </DialogHeader>
        {!review ? (
          <div className="flex items-center gap-2">
            <select className={selectClass} aria-label={t('batchReimbursement.book')} value={book}
              onChange={e => onSelect(e.target.value)}>
              {ledgers.map(l => <option value={l.ledger_id} key={l.ledger_id}>{l.ledger_name}</option>)}
            </select>
            <Button variant="outline" size="sm" disabled={!rows.length || stale || loading}
              onClick={() => {
                if (allSelected) {
                  setAmounts(new Map())
                  setChosenAccountId(undefined)
                  return
                }
                const next = new Map(amounts)
                for (const row of sameCurrency) {
                  if (next.size >= maxBatchSize) break
                  if (!next.has(row.id)) next.set(row.id, '')
                }
                setAmounts(next)
              }}>{t(amounts.size && allSelected ? 'batchReimbursement.clear' : 'batchReimbursement.all')}</Button>
          </div>
        ) : (
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <label className="min-w-0 space-y-1 text-xs font-medium">
              <span>{t('batchReimbursement.account')}</span>
              <select className={selectClass} value={account?.id ?? ''} disabled={saving || isLoading} onChange={e => setChosenAccountId(e.target.value)}>
                <option value="">{t(isLoading ? 'common.loading' : accounts.length ? 'recording.receivingAccountRequired' : 'batchReimbursement.noAccount')}</option>
                {accounts.map(a => (
                  <option key={a.id} value={a.id}>{a.name}{a.card_last_four ? ' · ' + a.card_last_four : ''}</option>
                ))}
              </select>
            </label>
            <label className="min-w-0 space-y-1 text-xs font-medium">
              <span>{t('batchReimbursement.time')}</span>
              <input type="datetime-local" className={selectClass} disabled={saving} value={time} step={1}
                min={TRANSACTION_TIME_MIN_LOCAL} max={isoToDatetimeLocal(new Date().toISOString())}
                onChange={e => setTime(e.target.value)} aria-invalid={!validTime} />
            </label>
          </div>
        )}
        <div key={String(review)} className="min-h-0 divide-y overflow-y-auto rounded-lg border">
          {shown.map(row => {
            const checked = amounts.has(row.id)
            const canAdd = compatible(row) && selected.length < maxBatchSize
            const name = row.category_name || t('recording.reimburse')
            return (
              <label key={row.id} className={'flex items-center gap-3 px-3 py-2 text-sm ' +
                (review ? '' : checked ? 'cursor-pointer bg-primary/5' : canAdd ? 'cursor-pointer hover:bg-muted' : 'opacity-50')}>
                {!review && <input className="h-4 w-4 accent-primary" type="checkbox" checked={checked}
                  disabled={!checked && !canAdd} onChange={() => toggle(row)} />}
                <span className="min-w-0 flex-1">
                  <span className="block break-words font-medium">{name}
                    {row.note && <span className="ml-2 font-normal text-muted-foreground">{row.note}</span>}
                  </span>
                  <span className="block break-words text-xs text-muted-foreground">
                    {date.format(new Date(row.happened_at))}{row.account_name && ' · ' + row.account_name}
                    {review && !masked && <> · {t('batchReimbursement.outstanding')} <Amount size="xs" value={outstandingMinor(row) / 100}
                      showCurrency compact={false} currency={currency} /></>}
                  </span>
                </span>
                {masked ? <span>••••••</span> : review ? (
                  <input className="h-9 w-28 rounded-md border bg-background px-2 text-right tabular-nums placeholder:text-muted-foreground" inputMode="decimal"
                    disabled={saving} aria-label={t('batchReimbursement.amount') + ' ' + name + ' ' + (row.note || '')}
                    placeholder={(outstandingMinor(row) / 100).toFixed(2)}
                    value={amounts.get(row.id) ?? ''} onChange={e => setAmounts(new Map(amounts).set(row.id, e.target.value))} />
                ) : <Amount value={outstandingMinor(row) / 100} currency={row.currency_code || base} showCurrency compact={false} />}
              </label>
            )
          })}
          {loading && <p className="px-4 py-6 text-center text-sm">{t('common.loading')}</p>}
          {!rows.length && !loading && !error && <p className="px-4 py-8 text-center text-sm text-muted-foreground">{t('batchReimbursement.empty')}</p>}
          {!loading && !review && more && <Button variant="ghost" className="w-full" onClick={() => setOffset(offset + pageSize)}>
            {t('batchReimbursement.more')}</Button>}
        </div>
        {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
        {review && !validTime && <p className="text-sm text-destructive" role="alert">{t('batchReimbursement.invalidTime')}</p>}
        {extra && <p className="text-xs text-amber-700 dark:text-amber-300">{t('batchReimbursement.extra')}</p>}
        <div className="flex items-center justify-between gap-2 text-sm" aria-live="polite">
          <span>{t('batchReimbursement.count', { count: selected.length })}</span>
          {plan && masked ? <span>••••••</span> : plan ? <Amount value={plan.total / 100} currency={currency} showCurrency compact={false} bold size="xl" />
            : <span className="text-destructive">{t('batchReimbursement.invalid')}</span>}
        </div>
        <DialogFooter className="flex-row justify-end">
          {review && !stale && <Button className="mr-auto" disabled={saving} variant="ghost"
            onClick={() => { setReview(false); setError('') }}>{t('common.back')}</Button>}
          <Button variant="outline" disabled={saving} onClick={onClose}>{t('common.cancel')}</Button>
          {stale ? <Button onClick={onRefresh}>{t('batchReimbursement.reload')}</Button>
            : review ? <Button disabled={!account || !plan || !validTime || saving || isLoading} onClick={() => void save()}>
                {t('batchReimbursement.commit')}</Button>
            : <Button disabled={selected.length < 2 || loading} onClick={() => setReview(true)}>{t('common.next')}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
