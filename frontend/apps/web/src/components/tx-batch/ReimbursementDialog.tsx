import { useDialogAmounts } from './useDialogAmounts'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ApiError, fetchReadAccounts, reimburseTransactions,
  type ReadAccount, type ReadLedger, type ReadTransaction,
} from '@beecount/api-client'
import {
  Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader,
  DialogTitle, useLocale, useT,
} from '@beecount/ui'
import { Amount, canWriteTransactions, isoToDatetimeLocal, resolveCurrencyFields, TRANSACTION_TIME_MIN_LOCAL } from '@beecount/web-features'
import { useAuth } from '../../context/AuthContext'
import { useSharedLedgerResources } from '../../context/SharedLedgerResourcesContext'
import { localizeError } from '../../i18n/errors'
import { bundleToReadResources, filterTransactionAccounts, isSharedEditorLedger } from '../../lib/shared-ledger-mappers'
import { makeAllocations, maxBatchSize, outstandingMinor } from '../../lib/reimbursementBatch'
import { lastReimbursementAccountId, rememberReimbursementAccount, settlementPrefill } from '../../lib/settlementDefaults'
import { dispatchOpenNewTx } from '../../lib/txDialogEvents'
import {
  ChangedClaims, claimCurrency, claimDate, claimMinor, claimsMatch, claimView, editedGroup, loadClaims, makeSheet,
  type ClaimLine, type ClaimView,
} from '../../lib/reimbursementSheet'
import { ReimbursementSheet } from './ReimbursementSheet'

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
  const [view, setView] = useState<ClaimView>(() =>
    props.initialSelection?.[0] ? claimView(props.initialSelection[0]) ?? 'pending' : 'pending')
  const [generation, setGeneration] = useState(0)
  const ledger = id ? props.ledgers.find(l => l.ledger_id === id) : props.ledgers[0]
  if (!ledger) return null
  return <BatchForm key={ledger.ledger_id + ':' + view + ':' + generation} {...props} ledger={ledger}
    initialSelection={!generation && ledger.ledger_id === props.activeId ? props.initialSelection : undefined}
    view={view} onSelect={next => { setId(next); setGeneration(n => n + 1) }}
    onView={next => { setView(next); setGeneration(n => n + 1) }} onRefresh={() => setGeneration(n => n + 1)} />
}

function BatchForm({ hideAmounts, ledgers, ledger, onClose, onSaved, onSelect, onRefresh, initialSelection, view, onView }: Props & {
  ledger: ReadLedger
  view: ClaimView
  onView: (view: ClaimView) => void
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
  const canReceive = view === 'pending' && ledger.role !== 'viewer' && canWriteTransactions(ledger.role)
  const [initial] = useState(initialSelection)
  const loaded = useRef(false)
  const [rows, setRows] = useState<ReadTransaction[]>([])
  const [loading, setLoading] = useState(true)
  const [month, setMonth] = useState('')
  const [query, setQuery] = useState('')
  const [onlySelected, setOnlySelected] = useState(false)
  const [editing, setEditing] = useState(false)
  const [lines, setLines] = useState<ClaimLine[]>([])
  const [dirty, setDirty] = useState(false)
  const discard = () => !dirty || window.confirm(t('claimSheet.discard'))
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
    // Keep one snapshot per ledger and view, even if auth refreshes during editing.
    // Export compares that snapshot with a new read. An explicit reload remounts this form.
    if (loaded.current) return
    const controller = new AbortController()
    setLoading(true)
    setError('')
    loadClaims(token, book, view, controller.signal).then(all => {
      if (controller.signal.aborted) return
      if (initial && !claimsMatch(initial, all)) throw new ChangedClaims()
      loaded.current = true
      setStale(false)
      setRows([...all.values()])
    }).catch(err => {
      if (!controller.signal.aborted) {
        setError(err instanceof ChangedClaims ? t('claimSheet.stale') : localizeError(err, t))
        setStale(true)
      }
    }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [token, book, initial, view, t])

  // Reading or exporting a report must not require a receiving account.
  useEffect(() => {
    if (!review || shared || !canReceive) return
    let active = true
    fetchReadAccounts(token, book).then(accounts => {
      if (active) setOwn(accounts)
    }).catch(err => { if (active) setError(localizeError(err, t)) })
    return () => { active = false }
  }, [token, book, shared, review, canReceive, t])

  const selected = useMemo(() => rows.filter(row => amounts.has(row.id)), [rows, amounts])
  const months = useMemo(() => [...new Set(rows.map(row => claimDate(row).slice(0, 7)))].sort().reverse(), [rows])
  const search = query.trim().toLowerCase()
  const filtered = rows.filter(row =>
    (!onlySelected || amounts.has(row.id)) && (!month || claimDate(row).startsWith(month)) &&
    (!search || [row.category_name, row.note, row.account_name].some(text => text?.toLowerCase().includes(search))))
  const first = selected[0] ?? filtered.find(row => claimMinor(row, view) > 0)
  const currency = first ? claimCurrency(first, base) : base
  const compatible = (row: ReadTransaction) => !selected.length || claimCurrency(row, base) === currency
  const selectable = filtered.filter(row => claimCurrency(row, base) === currency && claimMinor(row, view) > 0)
  const allSelected = selectable.length > 0 && selectable.every(row => amounts.has(row.id))
  const mixed = filtered.some(row => claimMinor(row, view) > 0 && claimCurrency(row, base) !== currency)
  const visibleSelected = filtered.filter(row => amounts.has(row.id)).length
  const accounts = filterTransactionAccounts({
    accounts: shared ? bundleToReadResources(bundle).accounts : own, currency, isSharedEditor: shared,
  }).filter(a => !a.hidden && a.id && a.name?.trim())
  const rememberedAccountId = useMemo(() => lastReimbursementAccountId(sessionUserId, book, currency),
    [sessionUserId, book, currency])
  // Loading or refreshing options must respect an explicit choice, including clearing it.
  const account = accounts.find(a => a.id === (chosenAccountId ?? rememberedAccountId))
  const plan = review ? makeAllocations(selected, amounts) : null
  const shown = review ? selected : filtered
  const total = review ? plan?.total : selected.reduce((sum, row) => sum + claimMinor(row, view), 0)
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
    if (!canReceive || !account || !validTime || !plan || selected.length < 2 || busy.current || stale) return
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

  function prepare() {
    const losesChanges = lines.some(line => editedGroup(line) && line.parts?.some(part => !amounts.has(part.id)))
    if (losesChanges && !window.confirm(t('claimSheet.discardMerged'))) return
    setLines(makeSheet(selected, view, lines))
    setEditing(true)
  }

  function receive() {
    if (!canReceive || !selected.length || selected.length > maxBatchSize || !discard()) return
    if (selected.length === 1) {
      onClose()
      dispatchOpenNewTx({
        ledgerId: book, currency,
        settlement: settlementPrefill(selected[0], 'reimbursement_receipt', null),
      })
    } else {
      setReview(true)
    }
  }

  return (
    <Dialog open onOpenChange={next => { if (!next && !busy.current && discard()) onClose() }}>
      <DialogContent showCloseButton={!saving} className={'flex max-h-[92dvh] min-w-0 flex-col gap-3 overflow-hidden p-4 sm:p-5 ' +
        (editing ? 'max-w-5xl' : review ? 'max-w-xl' : 'max-w-2xl')}>
        <DialogHeader className="pr-5">
          <div className="flex items-center gap-2">
            <DialogTitle>{t(editing ? 'claimSheet.sheet' : review ? 'batchReimbursement.review' : 'claimSheet.title')}</DialogTitle>
            {toggleAmounts}
          </div>
          <DialogDescription>{t(editing ? 'claimSheet.hint' : review ? 'batchReimbursement.adjust'
            : view === 'pending' ? 'claimSheet.pendingHint' : 'claimSheet.closedHint')}</DialogDescription>
        </DialogHeader>
        {editing ? (
          <ReimbursementSheet book={book} base={base} currency={currency} view={view} rows={selected} lines={lines} masked={masked}
            onChange={next => { setLines(next); setDirty(true) }} onBack={() => setEditing(false)}
            onExported={() => setDirty(false)} onStale={() => { setStale(true); setError(t('claimSheet.stale')) }} />
        ) : <>
          {!review ? <>
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex gap-1 rounded-lg bg-muted p-1">
                {(['pending', 'closed'] as const).map(key => (
                  <button key={key} type="button" aria-pressed={key === view}
                    className={'rounded-md px-3 py-1.5 text-sm ' + (key === view ? 'bg-card font-semibold shadow-sm' : 'text-muted-foreground')}
                    onClick={() => { if (key !== view && discard()) onView(key) }}>{t('claimSheet.' + key)}</button>
                ))}
              </div>
              <select className={selectClass + ' flex-1 basis-28'} aria-label={t('batchReimbursement.book')} value={book}
                onChange={e => { if (discard()) onSelect(e.target.value) }}>
                {ledgers.map(l => <option value={l.ledger_id} key={l.ledger_id}>{l.ledger_name}</option>)}
              </select>
            </div>
            <div className="flex items-center gap-2">
              <select aria-label={t('claimSheet.month')} className={selectClass + ' max-w-36'} value={month}
                onChange={e => setMonth(e.target.value)}>
                <option value="">{t('claimSheet.allMonths')}</option>
                {months.map(value => <option value={value} key={value}>{value}</option>)}
              </select>
              <input type="search" className={selectClass} placeholder={t('claimSheet.search')} aria-label={t('claimSheet.search')}
                value={query} onChange={e => setQuery(e.target.value)} />
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <button className="text-primary disabled:text-muted-foreground" disabled={!selectable.length || stale || loading}
                onClick={() => {
                  const next = new Map(amounts)
                  for (const row of selectable) {
                    if (allSelected) next.delete(row.id)
                    else if (!next.has(row.id)) next.set(row.id, '')
                  }
                  if (!next.size) setChosenAccountId(undefined)
                  setAmounts(next)
                }}>{t(allSelected ? 'claimSheet.clear' : 'claimSheet.select')}{mixed && ' · ' + currency}</button>
              <label className="flex items-center gap-1">
                <input type="checkbox" className="accent-primary" checked={onlySelected}
                  onChange={e => { setOnlySelected(e.target.checked); setMonth(''); setQuery('') }} />
                {t('claimSheet.selectedOnly')}
              </label>
              {mixed && <span className="text-muted-foreground">{t('claimSheet.singleCurrency')}</span>}
              {amounts.size > 0 && <button className="ml-auto text-muted-foreground"
                onClick={() => { setAmounts(new Map()); setOnlySelected(false); setChosenAccountId(undefined) }}>
                {t('claimSheet.reset')}</button>}
            </div>
          </> : (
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
              const canAdd = compatible(row) && claimMinor(row, view) > 0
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
                  ) : <Amount value={claimMinor(row, view) / 100} currency={row.currency_code || base} showCurrency compact={false} />}
                </label>
              )
            })}
            {loading && <p className="px-4 py-6 text-center text-sm">{t('common.loading')}</p>}
            {!shown.length && !loading && !error && <p className="px-4 py-8 text-center text-sm text-muted-foreground">{t('claimSheet.empty')}</p>}
          </div>
          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
          {review && !validTime && <p className="text-sm text-destructive" role="alert">{t('batchReimbursement.invalidTime')}</p>}
          {extra && <p className="text-xs text-amber-700 dark:text-amber-300">{t('batchReimbursement.extra')}</p>}
          <div className="flex items-center justify-between gap-2 text-sm" aria-live="polite">
            <span>{t('batchReimbursement.count', { count: selected.length })}
              {!review && selected.length > visibleSelected && <span className="block text-xs text-muted-foreground">
                {t('txBatch.hidden', { visible: visibleSelected, hidden: selected.length - visibleSelected })}
              </span>}
            </span>
            {masked ? <span>••••••</span> : total != null ? <Amount value={total / 100} currency={currency} showCurrency compact={false} bold size="xl" />
              : <span className="text-destructive">{t('batchReimbursement.invalid')}</span>}
          </div>
          {canReceive && selected.length > maxBatchSize && <p className="text-xs text-muted-foreground">{t('claimSheet.limit')}</p>}
          <DialogFooter className="flex-row flex-wrap justify-end">
            {review && !stale && <Button className="mr-auto" disabled={saving} variant="ghost"
              onClick={() => { setReview(false); setError('') }}>{t('common.back')}</Button>}
            <Button variant="outline" disabled={saving} onClick={() => { if (discard()) onClose() }}>{t('common.cancel')}</Button>
            {stale ? <Button onClick={() => { if (discard()) onRefresh() }}>{t('batchReimbursement.reload')}</Button>
              : review ? <Button disabled={!account || !plan || !validTime || saving || isLoading} onClick={() => void save()}>
                  {t('batchReimbursement.commit')}</Button>
              : <>
                {canReceive && <Button variant="outline" disabled={!selected.length || selected.length > maxBatchSize || loading}
                  onClick={receive}>{t('claimSheet.receive')}</Button>}
                <Button disabled={!selected.length || loading} onClick={prepare}>{t('claimSheet.prepare')}</Button>
              </>}
          </DialogFooter>
        </>}
      </DialogContent>
    </Dialog>
  )
}
