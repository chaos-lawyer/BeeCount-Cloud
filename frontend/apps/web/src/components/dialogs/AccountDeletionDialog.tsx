import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRight, Trash2, Undo2 } from 'lucide-react'

import {
  ApiError, deleteAccount, previewAccountDeletion,
  type AccountDeletionPreview, type AccountDeletionTarget, type ReadAccount
} from '@beecount/api-client'
import {
  Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, useLocale, useT
} from '@beecount/ui'
import { Amount, useDialogAmounts } from '@beecount/web-features'

import { useAmountVisibility } from '../AmountVisibility'
import { useLedgerWrite } from '../../app/useLedgerWrite'
import { useAuth } from '../../context/AuthContext'
import { localizeError } from '../../i18n/errors'
import { canMoveTo, destinationLabels, fillUndecided, reviewDecisions, type AccountChoices } from '../../lib/accountDeletion'

const pageSize = 25

function DestinationSelect({ targets, labels, value, label, placeholder, onSelect }: {
  targets: AccountDeletionTarget[]
  labels: Map<string, string>
  value?: AccountDeletionTarget
  label: string
  placeholder: string
  onSelect: (target: AccountDeletionTarget | undefined) => void
}) {
  const t = useT()
  return (
    <select
      aria-label={label} value={value?.id ?? ''} disabled={!targets.length}
      onChange={event => onSelect(targets.find(target => target.id === event.target.value))}
      className="h-9 w-full min-w-0 truncate rounded-md border bg-background px-2 text-sm disabled:opacity-65"
    >
      <option value="">{targets.length ? placeholder : t('accounts.delete.noTarget')}</option>
      {targets.map(target => (
        <option key={target.id} value={target.id}>
          {labels.get(target.id)}
        </option>
      ))}
    </select>
  )
}

export function AccountDeletionDialog({ account, ledgerId, onClose, onDeleted }: {
  account: ReadAccount
  ledgerId: string
  onClose: () => void
  onDeleted: () => void
}) {
  const t = useT()
  const { locale } = useLocale()
  const { token } = useAuth()
  const [hideAmounts] = useAmountVisibility()
  const { masked, toggle } = useDialogAmounts(hideAmounts)
  const { fetchBase } = useLedgerWrite()
  const [preview, setPreview] = useState<AccountDeletionPreview>()
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const [choices, setChoices] = useState<AccountChoices>({})
  const [bulkTarget, setBulkTarget] = useState<AccountDeletionTarget>()
  const [confirm, setConfirm] = useState(false)
  const [saving, setSaving] = useState(false)
  const [page, setPage] = useState(0)
  const busy = useRef(false)
  const date = useMemo(() => new Intl.DateTimeFormat(locale, {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
  }), [locale])
  const review = useMemo(() => preview && reviewDecisions(preview, choices), [preview, choices])
  const labels = useMemo(() => destinationLabels(preview?.targets ?? []), [preview])
  const count = preview?.transactions.length ?? 0
  const start = page * pageSize
  const end = Math.min(count, start + pageSize)
  const name = preview?.name ?? account.name

  useEffect(() => {
    const controller = new AbortController()
    setError('')
    setPreview(undefined)
    setConfirm(false)
    setChoices({})
    setBulkTarget(undefined)
    setPage(0)
    previewAccountDeletion(token, ledgerId, account.id, controller.signal)
      .then(data => {
        if (controller.signal.aborted) return
        setPreview(data)
        setConfirm(!data.transactions.length)
      })
      .catch(err => {
        if (!controller.signal.aborted) setError(localizeError(err, t))
      })
    return () => controller.abort()
  }, [token, ledgerId, account.id, reload, t])

  async function submit() {
    if (!confirm || !preview || !review || review.pending || busy.current) return
    busy.current = true
    setSaving(true)
    setError('')
    try {
      const base = await fetchBase(ledgerId)
      await deleteAccount(token, ledgerId, account.id, base, {
        expected_revision: preview.revision, decisions: review.decisions
      })
      onDeleted()
    } catch (err) {
      if (err instanceof ApiError && err.code === 'ACCOUNT_DELETION_DEPENDENCY') {
        setError(t('accounts.delete.dependency'))
        setConfirm(false)
      } else if (err instanceof ApiError && (err.status === 409 || err.status === 404)) {
        // Never replay destructive decisions against an updated list.
        setPreview(undefined)
        setError(err.code === 'ACCOUNT_DELETION_AMBIGUOUS' ? localizeError(err, t) : t('accounts.delete.changed'))
      } else {
        setError(localizeError(err, t))
      }
    } finally {
      setSaving(false)
      busy.current = false
    }
  }

  return (
    <Dialog open onOpenChange={open => { if (!open && !busy.current) onClose() }}>
      <DialogContent showCloseButton={!saving}
        className={'flex max-h-[92dvh] flex-col gap-3 overflow-hidden p-4 sm:p-5 ' + (count ? 'max-w-3xl' : 'max-w-md')}>
        <DialogHeader className="pr-5">
          <div className="flex items-center gap-2">
            <DialogTitle className="min-w-0 break-words">
              {t(confirm ? 'accounts.delete.confirmMessage' : 'accounts.delete.title', { name })}
            </DialogTitle>
            {count > 0 && toggle}
          </div>
          <DialogDescription>
            {!preview ? (error ? null : t('common.loading'))
              : !count ? t('accounts.delete.empty')
              : confirm ? t('accounts.delete.warning', { moved: review!.moved, deleted: review!.deleted })
              : t('accounts.delete.intro', { count, currency: preview.currency })}
          </DialogDescription>
        </DialogHeader>
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {preview && review && count > 0 ? (
          <>
            {!confirm && count > 1 && preview.targets.length > 0 ? (
              <div className="flex items-center gap-2 rounded-lg bg-muted/60 p-2">
                <DestinationSelect labels={labels} targets={preview.targets} value={bulkTarget}
                  label={t('accounts.delete.bulk')} placeholder={t('accounts.delete.bulk')} onSelect={setBulkTarget} />
                <Button variant="outline" size="sm"
                  disabled={!bulkTarget || !preview.transactions.some((tx, i) => !choices[i] && canMoveTo(tx, bulkTarget))}
                  onClick={() => {
                    if (bulkTarget) setChoices(fillUndecided(preview, choices, bulkTarget))
                  }}>{t('accounts.delete.fill')}</Button>
              </div>
            ) : null}
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <span aria-live="polite">{t('accounts.delete.progress', {
                pending: review.pending, moved: review.moved, deleted: review.deleted
              })}</span>
              {count > pageSize && (
                <div className="flex items-center gap-2">
                  <button disabled={!page} className="disabled:opacity-40" onClick={() => setPage(page - 1)}>{t('pagination.prev')}</button>
                  <span>{start + 1}–{end} / {count}</span>
                  <button disabled={end === count} className="disabled:opacity-40" onClick={() => setPage(page + 1)}>{t('pagination.next')}</button>
                </div>
              )}
            </div>
            <ol key={String(confirm) + page} className="min-h-0 divide-y overflow-y-auto rounded-lg border">
              {preview.transactions.slice(start, end).map((tx, offset) => {
                const index = start + offset
                const choice = choices[index]
                const remove = choice === 'delete'
                const other = tx.other_account_name || tx.other_account_id
                const type = t('enum.txType.' + tx.tx_type)
                const title = tx.side === 'account' ? (tx.category || type)
                  : tx.side === 'from' && other ? t('accounts.delete.out', { name: other })
                  : tx.side === 'to' && other ? t('accounts.delete.in', { name: other }) : type
                const targets = preview.targets.filter(target => canMoveTo(tx, target))
                return (
                  <li key={index} className={'flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center sm:gap-4 ' +
                    (remove ? 'bg-destructive/5' : '')}>
                    <div className="min-w-0 flex-1 text-sm">
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="break-words font-medium">{title}</span>
                        <Amount masked={masked} value={tx.amount} currency={tx.currency} showCurrency compact={false} bold
                          className="shrink-0" tone={tx.tx_type === 'income' ? 'positive' : tx.tx_type === 'expense' ? 'negative' : 'default'} />
                      </div>
                      {tx.note && <div className="break-words text-xs">{tx.note}</div>}
                      <div className="mt-1 break-words text-xs text-muted-foreground">
                        {date.format(new Date(tx.happened_at))} · {tx.ledger_name}{tx.category ? ' · ' + type : ''}
                      </div>
                    </div>
                    <div className="flex min-w-0 items-center gap-2 sm:w-[44%]">
                      {confirm || remove ? (
                        <span className={'flex min-w-0 flex-1 items-center gap-1 break-all text-sm ' + (remove ? 'text-destructive' : '')}>
                          {remove ? <><Trash2 size={15} />{t('accounts.delete.withTx')}</>
                            : <><ArrowRight size={16} className="shrink-0" />{choice && labels.get(choice.id)}</>}
                        </span>
                      ) : (
                        <DestinationSelect labels={labels} targets={targets} value={choice} placeholder={t('accounts.delete.move')}
                          label={t('accounts.delete.move') + ' ' + (index + 1)}
                          onSelect={target => setChoices({ ...choices, [index]: target })} />
                      )}
                      {!confirm && (
                        <Button variant="outline" size="sm" className={'shrink-0 gap-1 ' + (remove ? '' : 'text-destructive')}
                          onClick={() => setChoices({ ...choices, [index]: remove ? undefined : 'delete' })}>
                          {remove ? <Undo2 size={14} /> : <Trash2 size={14} />}
                          {t(remove ? 'accounts.delete.undo' : 'accounts.delete.withTx')}
                        </Button>
                      )}
                    </div>
                  </li>
                )
              })}
            </ol>
          </>
        ) : null}
        <DialogFooter className="flex-wrap">
          {confirm && count > 0 && (
            <Button variant="ghost" className="mr-auto" disabled={saving}
              onClick={() => { setConfirm(false); setPage(0) }}>{t('common.back')}</Button>
          )}
          <Button variant="outline" disabled={saving} onClick={onClose}>{t('common.cancel')}</Button>
          {!preview && error && <Button onClick={() => setReload(reload + 1)}>{t('shell.refresh')}</Button>}
          {preview && review && (!confirm ? (
            <Button disabled={review.pending > 0} onClick={() => { setError(''); setPage(0); setConfirm(true) }}>
              {t('common.next')}
            </Button>
          ) : (
            <Button variant="destructive" disabled={saving} onClick={() => void submit()}>
              {t(review.deleted ? 'accounts.delete.commitWithTx' : 'accounts.delete.commit', { count: review.deleted })}
            </Button>
          ))}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
