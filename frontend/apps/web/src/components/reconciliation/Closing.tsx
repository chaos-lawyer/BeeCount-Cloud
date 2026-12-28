import { useState } from 'react'
import type { StatementDetail, ClosingPatch, FollowupState } from '@beecount/api-client'
import { useT } from '@beecount/ui'
import { minor } from './reviewModel'
import { TxInfo } from './Shared'

type Props = {
  data: StatementDetail
  submit: (patch: ClosingPatch) => void
}

export function parseBalance(text: string) {
  if (!text.trim()) return null
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(text.trim())) return undefined
  const value = Math.round(Number(text) * 100)
  return Number.isSafeInteger(value) ? value : undefined
}

export function Closing({ data, submit, inspect }: Props & { inspect: () => void }) {
  const t = useT()
  const work = data.closing!
  const [entry, setEntry] = useState(work.bank_minor == null ? '' : String(work.bank_minor / 100))
  const entered = parseBalance(entry)
  const dirty = data.closing_minor == null && entered !== work.bank_minor
  const difference = work.difference_minor
  return <section className="card space-y-3 p-4 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <strong>{t('recon.close.title')} · {data.period_end}</strong>
        <p className="text-xs text-muted-foreground">{t('recon.close.' + work.basis)}</p>
      </div>
      <button type="button" className="rc-btn" onClick={inspect}>
        {t('recon.ledgerOnly')} {data.ledger_only.length} · {t('recon.close.pendingCount', { count: work.pending })}
      </button>
    </div>
    <dl className="grid gap-3 rounded-lg bg-muted/40 px-3 py-2 sm:grid-cols-3">
      <div><dt className="text-xs text-muted-foreground">{t('recon.close.bank')}</dt>
        <dd className="font-medium tabular-nums">{work.bank_minor == null ? t('recon.close.unknown') : minor(work.bank_minor)}</dd></div>
      <div><dt className="text-xs text-muted-foreground">{t('recon.close.book')}</dt>
        <dd className="font-medium tabular-nums">{minor(work.ledger_minor)}</dd></div>
      <div><dt className="text-xs text-muted-foreground">{t('recon.close.gap')}</dt>
        <dd className={'font-semibold tabular-nums ' + (difference ? 'text-expense' : '')}>
          {difference == null ? '—' : minor(difference, data.currency, true)}
        </dd></div>
    </dl>
    {data.closing_minor == null && !work.snapshot && (
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-xs">
          {t('recon.close.bank')} ({data.currency})
          <input type="text" inputMode="decimal" className="w-32 rounded border bg-background px-2 py-1"
            aria-invalid={entered === undefined} value={entry} onChange={e => setEntry(e.target.value)} />
        </label>
        <button type="button" className="rc-btn" disabled={entered === undefined || !dirty}
          onClick={() => submit({ action: 'balance', bank_minor: entered ?? null })}>{t('recon.close.save')}</button>
      </div>
    )}
    <div className="flex flex-wrap items-center justify-between gap-2">
      {work.snapshot ? <>
        <p role="status" className={work.stale ? 'text-expense' : 'rc-success'}>
          {t(work.stale ? 'recon.close.stale' : 'recon.close.closed')} · {minor(work.snapshot.bank_minor)}
          {' · '}{new Date(work.snapshot.closed_at).toLocaleDateString()}
        </p>
        <button type="button" className="rc-btn" onClick={() => submit({ action: 'reopen' })}>
          {t('recon.close.reopen')}
        </button>
      </> : <>
        <p className="text-xs text-muted-foreground">{t('recon.close.requirements')}</p>
        <button type="button" className="rc-btn rc-primary" disabled={!work.can_close || dirty}
          onClick={() => submit({ action: 'close' })}>{t('recon.close.confirm')}</button>
      </>}
    </div>
  </section>
}

export function Followups({ data, submit }: Props) {
  const t = useT()
  const marks = new Map(data.closing?.followups.map(row => [row.id, row]))
  const cards = new Set(Object.values(data.bindings))
  return <div className="divide-y">
    {data.ledger_only.map(tx => {
      const mark = marks.get(tx.id)
      const outgoing = tx.type === 'transfer' && tx.from_account_id && cards.has(tx.from_account_id)
      return <div key={tx.id} className="space-y-1 py-2">
        <TxInfo tx={tx} transferOut={!!outgoing} />
        {mark && <label className="flex flex-wrap items-center justify-end gap-2 text-xs">
          {mark.carried && <span className="rc-tag rc-amber">{t('recon.close.carried')}</span>}
          {t('recon.state')}
          <select className="rounded border bg-background px-2 py-1.5" value={mark.state}
            disabled={!!data.closing?.snapshot}
            onChange={e => submit({ action: 'mark', tx_id: tx.id, state: e.target.value as FollowupState })}>
            {(['pending', 'wrong_card', 'cross_period', 'resolved'] as const).map(state =>
              <option key={state} value={state}>{t('recon.close.' + state)}</option>)}
          </select>
        </label>}
      </div>
    })}
  </div>
}
