import { transactionAmountClass } from '@beecount/web-features'
import { Cloud, CloudAlert, CloudOff, CloudUpload, HardDrive, RefreshCw } from 'lucide-react'
import { useState } from 'react'

import type { TxPayload } from '@beecount/api-client'
import {
  Button, Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger,
  normalizeLocale, useLocale, useT, useToast,
} from '@beecount/ui'

import { dictionaries } from '../i18n'
import { discardOperation, getLocalSync, resolveOperation, syncNow, useLocalSync, type Operation } from '../local/store'
import { useAmountVisibility } from './AmountVisibility'

export function confirmDiscardOnLogout(): boolean {
  return !getLocalSync().operations.length || window.confirm(dictionaries[normalizeLocale(document.documentElement.lang)]['localSync.logout'])
}

const icons = {
  unavailable: HardDrive, attention: CloudAlert, offline: CloudOff, syncing: RefreshCw,
  failed: CloudAlert, queued: CloudUpload, ready: Cloud, online: Cloud,
}

function syncState(status: ReturnType<typeof useLocalSync>) {
  if (status.unavailable) return 'unavailable'
  if (status.operations.some(op => op.error)) return 'attention'
  if (!status.online) return 'offline'
  if (status.syncing) return 'syncing'
  if (status.failed) return 'failed'
  if (status.operations.length) return 'queued'
  return status.lastSync ? 'ready' : 'online'
}

const errorKeys: Record<string, string> = {
  REVISION_CONFLICT: 'localSync.conflict',
  TX_NOT_FOUND: 'localSync.missingTx',
  LEDGER_NOT_FOUND: 'localSync.missingLedger',
  PERMISSION_DENIED: 'error.WRITE_ROLE_FORBIDDEN',
  WRITE_ROLE_FORBIDDEN: 'error.WRITE_ROLE_FORBIDDEN',
  WRITE_VALIDATION_FAILED: 'error.WRITE_VALIDATION_FAILED',
}

// Show the values the user is about to replace, never raw JSON or attachment URLs.
type Preview = Partial<Omit<TxPayload, 'category_kind'>>

function TransactionPreview({ label, tx, hidden }: { label: string; tx: Preview; hidden: boolean }) {
  const { locale, t } = useLocale()
  const amount = (value: number) => hidden ? '••••••' : value.toLocaleString(locale, {
    minimumFractionDigits: 2, maximumFractionDigits: 2,
  })
  const details = tx.financial_details
  const fields = [
    tx.tx_type && t('enum.txType.' + tx.tx_type),
    tx.category_name,
    tx.tx_type === 'transfer' ? [tx.from_account_name, tx.to_account_name].filter(Boolean).join(' → ') : tx.account_name,
    Array.isArray(tx.tags) ? tx.tags.join(', ') : tx.tags,
    tx.attachments?.length ? t('detail.transaction.attachmentsCount', { count: tx.attachments.length }) : null,
    tx.exclude_from_stats && t('accounts.balance.adjust.excludeFromStats'),
    tx.exclude_from_budget && t('accounts.balance.adjust.excludeFromBudget'),
    details?.debt_kind && t('recording.debt.' + details.debt_kind),
    details?.reimbursement_closed && t('recording.closedReimbursement'),
    details?.fee_minor ? t('recording.fee') + ' ' + amount(details.fee_minor / 100) : null,
    details?.discount_minor ? t('recording.discount') + ' ' + amount(details.discount_minor / 100) : null,
  ].filter(Boolean)
  return (
    <div className="min-w-0 space-y-1 rounded-lg bg-muted/50 p-2.5 text-xs [overflow-wrap:anywhere]">
      <div className="flex flex-wrap justify-between gap-1.5 text-muted-foreground">
        <span>{label}</span>
        {tx.happened_at && <time dateTime={tx.happened_at}>{new Date(tx.happened_at).toLocaleString(locale)}</time>}
      </div>
      {tx.amount != null && <div className={`text-sm font-semibold tabular-nums ${transactionAmountClass(tx, hidden)}`}>{tx.currency_code} {amount(tx.amount)}</div>}
      <div>{fields.join(' · ')}</div>
      {/* Generated adjustment notes can contain the unmasked account balance. */}
      {!hidden && tx.note && <p className="whitespace-pre-wrap text-muted-foreground">{tx.note}</p>}
    </div>
  )
}

export function PendingChange({ op, hidden, busy, online }: {
  op: Operation; hidden: boolean; busy: boolean; online: boolean
}) {
  const t = useT()
  const toast = useToast()
  const [saving, setSaving] = useState(false)
  const deleting = op.method === 'DELETE'
  const current = op.error === 'REVISION_CONFLICT' && op.method !== 'POST' ? op.current : null

  const errorKey = op.error === 'REVISION_CONFLICT' && !current
    ? (current === null ? 'localSync.missingTx' : 'localSync.fetchConflict')
    : errorKeys[op.error ?? ''] ?? 'localSync.rejected'

  async function apply(discard: boolean) {
    const prompt = discard ? 'localSync.confirmDiscard' : deleting ? 'localSync.confirmDelete' : 'localSync.confirmOverwrite'
    if (!window.confirm(t(prompt))) return
    setSaving(true)
    try {
      if (discard) await discardOperation(op.id)
      else if (current?.revision != null) await resolveOperation(op.id, current.revision)
    } catch {
      toast.error(t('localSync.failed'), t('notice.error'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <li className="space-y-2 border-t py-3">
      <div className="flex justify-between gap-2 text-sm font-medium">
        <span className="min-w-0 truncate" title={op.ledgerName}>{op.ledgerName}</span>
        <span className="shrink-0 text-muted-foreground">{t('localSync.' + op.method)}</span>
      </div>
      {op.error && <p className="text-sm text-destructive">{t(errorKey)}</p>}
      <div className={current ? 'grid gap-2 sm:grid-cols-2' : ''}>
        <TransactionPreview label={t('localSync.local')} tx={{ ...op.original, ...op.body }} hidden={hidden} />
        {current && <TransactionPreview label={t('localSync.server')} tx={current} hidden={hidden} />}
      </div>
      <div className="flex flex-wrap justify-end gap-1">
        <Button type="button" size="sm" variant="ghost" disabled={busy || saving}
          onClick={() => void apply(true)}>{t('localSync.discard')}</Button>
        {current?.revision != null && (
          <Button type="button" size="sm" variant={deleting ? 'destructive' : 'default'}
            disabled={!online || busy || saving} onClick={() => void apply(false)}>
            {t(deleting ? 'localSync.delete' : 'localSync.overwrite')}
          </Button>
        )}
      </div>
    </li>
  )
}

export function LocalSyncStatus() {
  const { locale, t } = useLocale()
  const [hidden] = useAmountVisibility()
  const status = useLocalSync()
  const [open, setOpen] = useState(false)
  const state = syncState(status)
  const Icon = icons[state]
  const { online, unavailable, lastSync, syncing, operations } = status
  const count = operations.length
  const summary = t('localSync.' + state)
  const pending = t('localSync.count', { count })
  const label = [t('localSync.title'), summary, count ? pending : null].filter(Boolean).join(' · ')
  const warning = state === 'attention' || state === 'failed' || unavailable

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button type="button" title={label} aria-label={label}
          className={`relative inline-flex size-8 items-center justify-center rounded-lg hover:bg-muted md:size-9 ${warning ? 'text-destructive' : 'text-muted-foreground'}`}>
          <Icon size={18} aria-hidden className={state === 'syncing' ? 'motion-safe:animate-spin' : undefined} />
          {count > 0 && (
            <span aria-hidden className={`absolute -right-0.5 top-0 min-w-4 rounded-full px-1 text-[10px] font-semibold leading-4 ${warning ? 'bg-destructive text-destructive-foreground' : 'bg-primary text-primary-foreground'}`}>
              {count > 99 ? '99+' : count}
            </span>
          )}
        </button>
      </DialogTrigger>
      <DialogContent className="max-h-[85dvh] max-w-xl gap-3 overflow-y-auto p-4 sm:p-6">
        <DialogHeader className="pr-6">
          <DialogTitle>{t('localSync.title')}</DialogTitle>
          <DialogDescription aria-live="polite">
            <span className="block font-medium text-foreground">{summary}</span>
            {lastSync ? t('localSync.last', { time: new Date(lastSync).toLocaleString(locale) }) : t('localSync.never')}
          </DialogDescription>
        </DialogHeader>
        {unavailable ? <p className="text-sm text-muted-foreground">{t('localSync.onlineOnly')}</p> : (
          <>
            {!online && <p className="text-sm text-muted-foreground">{t('localSync.reconnect')}</p>}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm">{pending}</span>
              <Button type="button" size="sm" variant="outline" disabled={!online || syncing} onClick={() => syncNow()}>
                <RefreshCw size={14} aria-hidden className={`mr-2 ${syncing ? 'motion-safe:animate-spin' : ''}`} />
                {t('localSync.now')}
              </Button>
            </div>
            {open && count > 0 && (
              <ul aria-label={pending} className="min-w-0">
                {operations.map(op => <PendingChange key={op.id} op={op} hidden={hidden} busy={syncing} online={online} />)}
              </ul>
            )}
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
