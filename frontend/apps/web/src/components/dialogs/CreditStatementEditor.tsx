import { useState } from 'react'
import { ApiError, saveCreditStatement } from '@beecount/api-client'
import { Button, useT } from '@beecount/ui'
import { creditStatementDate, type CreditCardStatement } from '@beecount/web-features'

import { useAuth } from '../../context/AuthContext'
import { CREDIT_ALLOCATION_CHANGED, hasCreditBill } from '../../lib/creditStatementLoader'

export function statementAmountMinor(input: string): number | null {
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(input.trim())
  if (!match) return null
  const minor = Number(match[1] + (match[2] ?? '').padEnd(2, '0'))
  return Number.isSafeInteger(minor) ? minor : null
}

function decimal(minor: number) {
  const digits = String(minor).padStart(3, '0')
  return digits.slice(0, -2) + '.' + digits.slice(-2)
}

export function CreditStatementEditor({ statement, currency, refresh }: {
  statement: CreditCardStatement
  currency: string
  refresh?: () => void
}) {
  const t = useT()
  const { token } = useAuth()
  const { decision } = statement
  const actual = decision?.amount_minor ?? null
  const confirmed = decision?.confirmed_paid ?? false
  const candidate = decision?.candidate
  const date = creditStatementDate(statement.cycle.statementDate)
  const [editing, setEditing] = useState(false)
  const [input, setInput] = useState(actual == null ? '' : decimal(actual))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const entered = statementAmountMinor(input)

  function toggleEditor() {
    setInput(actual == null ? '' : decimal(actual))
    setError('')
    setEditing(!editing)
  }

  async function save(amount: number | null, paid: boolean, bankId?: string) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await saveCreditStatement(token, {
        account_id: statement.accountSyncId, statement_date: date, rule: statement.rule,
        version: decision?.version ?? 0, amount_minor: amount, confirmed_paid: paid,
        ...(bankId ? { bank_statement_id: bankId } : {}),
      })
      window.dispatchEvent(new Event(CREDIT_ALLOCATION_CHANGED))
    } catch (err) {
      setError(err instanceof ApiError && err.status === 409
        ? 'accounts.credit.actual.conflict' : 'accounts.credit.actual.failed')
    } finally {
      setBusy(false)
    }
  }

  return <fieldset disabled={busy} className="mt-2 min-w-0 space-y-2 text-left text-xs">
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
      <button type="button" className="py-1 font-medium text-primary hover:underline" aria-expanded={editing}
        onClick={toggleEditor}>
        {t(editing ? 'common.cancel' : actual == null ? 'accounts.credit.actual.enter' : 'accounts.credit.actual.edit')}
      </button>
      {!editing && candidate && actual !== candidate.amount_minor &&
        <button type="button" className="py-1 font-medium text-primary hover:underline" onClick={toggleEditor}>
          {t('accounts.credit.actual.bank')}
        </button>}
      {!editing && (confirmed || (hasCreditBill(statement) && !statement.isPaidOff)) &&
        <button type="button" className="py-1 font-medium text-primary hover:underline"
          onClick={() => void save(actual, !confirmed)}>
          {t(confirmed ? 'accounts.credit.actual.undo' : 'accounts.credit.actual.confirm')}
        </button>}
    </div>
    {editing && <div className="space-y-2 rounded-lg border bg-background p-3">
      <div className="flex flex-wrap items-end gap-2">
        <label className="min-w-0 flex-1 space-y-1">
          <span>{t('accounts.credit.actual.field', { date })} · {currency}</span>
          <input className="block h-9 w-full rounded-md border bg-background px-2 text-sm tabular-nums"
            inputMode="decimal" value={input} placeholder={statement.hasHistory ? statement.estimatedDue.toFixed(2) : '0.00'}
            aria-invalid={!!input && entered === null} onChange={event => setInput(event.target.value)} />
        </label>
        <Button size="sm" type="button" disabled={entered == null || entered === actual}
          onClick={() => void save(entered, confirmed)}>{t('common.save')}</Button>
      </div>
      {input && entered == null && <p role="alert" className="text-destructive">{t('accounts.credit.actual.invalid')}</p>}
      {candidate && actual !== candidate.amount_minor &&
        <div className="flex flex-wrap items-center justify-between gap-1 rounded-md bg-muted/50 px-2 py-1">
          <span>{candidate.bank} · {decimal(candidate.amount_minor)} {currency}</span>
          <button type="button" className="py-1 font-medium text-primary hover:underline"
            onClick={() => void save(candidate.amount_minor, confirmed, candidate.statement_id)}>
            {t('accounts.credit.actual.adopt')}
          </button>
        </div>}
      {actual != null && <button type="button" className="font-medium text-primary hover:underline"
        onClick={() => void save(null, confirmed)}>{t('accounts.credit.actual.reset')}</button>}
      <p className="text-muted-foreground">{t('accounts.credit.actual.hint')}</p>
    </div>}
    {confirmed && <p className="text-muted-foreground">{t('accounts.credit.actual.confirmedHint')}</p>}
    {error && <p role="alert" className="text-destructive">{t(error)}{' '}
      <button type="button" className="underline" onClick={refresh}>{t('recon.refresh')}</button>
    </p>}
  </fieldset>
}
