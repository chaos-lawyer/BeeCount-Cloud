import { useState } from 'react'
import { saveCreditAllocation } from '@beecount/api-client'
import { Button, useT } from '@beecount/ui'
import { creditStatementDate, formatTransactionTime, TransactionDateButton, type CreditCardStatement, type StatementPayment } from '@beecount/web-features'

import { useAuth } from '../../context/AuthContext'
import { CREDIT_ALLOCATION_CHANGED } from '../../lib/creditStatementLoader'

export function CreditPayments({ statement, currency, refresh, onAddForDate }: {
  onAddForDate?: (day: string) => void
  statement: CreditCardStatement
  currency: string
  refresh?: () => void
}) {
  const t = useT()
  const { token } = useAuth()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  if (!statement.payments.length) return null

  async function save(row: StatementPayment, amount_minor: number | null) {
    const { tx } = row
    if (busy || !tx.ledger_id || !tx.id || tx.revision == null) return
    setBusy(true)
    setFailed(false)
    try {
      await saveCreditAllocation(token, {
        account_id: statement.accountSyncId,
        statement_date: creditStatementDate(statement.cycle.statementDate),
        rule: statement.rule,
        tx_id: tx.id, ledger_id: tx.ledger_id, revision: tx.revision, amount_minor, version: row.version,
        offset_minutes: -new Date(tx.happened_at).getTimezoneOffset(),
      })
      window.dispatchEvent(new Event(CREDIT_ALLOCATION_CHANGED))
      refresh?.()
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  return <details className="mt-2 text-left text-xs">
    <summary className="cursor-pointer text-center font-medium text-primary">
      {t('accounts.credit.allocation.edit', { count: statement.payments.length })}
    </summary>
    <p className="my-2 text-muted-foreground">{t('accounts.credit.allocation.hint')}</p>
    {failed && <p role="alert" className="text-destructive">
      {t('accounts.credit.allocation.failed')} <button type="button" className="underline" onClick={refresh}>{t('recon.refresh')}</button>
    </p>}
    <fieldset disabled={busy} className="max-h-52 divide-y overflow-auto">
      {statement.payments.map(row => <Payment key={JSON.stringify([row.tx.ledger_id, row.tx.id])}
        onAddForDate={onAddForDate} row={row} currency={currency} save={value => void save(row, value)} />)}
    </fieldset>
  </details>
}

function Payment({ row, currency, save, onAddForDate }: {
  onAddForDate?: (day: string) => void
  row: StatementPayment
  currency: string
  save: (minor: number | null) => void
}) {
  const t = useT()
  const { tx } = row
  const [input, setInput] = useState((row.assignedMinor / 100).toFixed(2))
  const entered = Math.round(Number(input) * 100)
  const valid = /^\d+(\.\d{1,2})?$/.test(input) && Number.isSafeInteger(entered) &&
    entered <= Math.round(tx.amount * 100)
  return <div className="space-y-1 py-2">
    <div className="flex flex-wrap justify-between gap-2">
      <span>
        <TransactionDateButton day={formatTransactionTime(tx.happened_at, 'date')} onAddForDate={onAddForDate}>
          {new Date(tx.happened_at).toLocaleDateString()}
        </TransactionDateButton>
        {' · '}{tx.from_account_name || tx.note || t('enum.txType.income')}
      </span>
      <strong className="tabular-nums">{tx.amount.toFixed(2)} {currency}</strong>
    </div>
    {row.stale && <p className="text-amber-700 dark:text-amber-300">{t('accounts.credit.allocation.stale')}</p>}
    <div className="flex flex-wrap items-center gap-2">
      <label className="flex items-center gap-1">
        {t('accounts.credit.allocation.assign')}
        <input className="w-24 rounded border bg-background px-2 py-1" value={input}
          inputMode="decimal" aria-invalid={!valid} onChange={e => setInput(e.target.value)} />
      </label>
      <Button size="sm" variant="outline" disabled={!valid || tx.revision == null}
        onClick={() => save(entered)}>{t('common.save')}</Button>
      {(row.manual || row.stale) && <Button size="sm" variant="ghost" onClick={() => save(null)}>
        {t('accounts.credit.allocation.reset')}
      </Button>}
    </div>
  </div>
}
