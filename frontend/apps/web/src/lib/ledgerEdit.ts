import type { LedgerMetaPayload, ReadLedger } from '@beecount/api-client'

export type LedgerForm = {
  ledger_name: string
  currency: string
  month_start_day: number
  /** An untouched icon follows live profile changes. An empty string resets it. */
  icon?: string
}

/** A personal icon is a profile preference, even on a shared ledger. */
export function ledgerChanges(ledger: ReadLedger, form: LedgerForm, currentIcon = '') {
  const meta: LedgerMetaPayload = {}
  if (ledger.role === 'owner') {
    const name = form.ledger_name.trim()
    if (name !== ledger.ledger_name.trim()) meta.ledger_name = name
    if (form.currency !== ledger.currency) meta.currency = form.currency
    if (form.month_start_day !== (ledger.month_start_day ?? 1)) meta.month_start_day = form.month_start_day
  }
  return {
    meta: Object.keys(meta).length ? meta : null,
    icon: form.icon !== currentIcon ? form.icon : undefined,
  }
}
