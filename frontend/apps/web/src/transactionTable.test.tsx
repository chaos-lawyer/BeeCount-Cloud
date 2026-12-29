import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { WorkspaceTransaction } from '@beecount/api-client'
import { LocaleProvider } from '@beecount/ui'
import { orderTransactionPage, TransactionList, TransactionTable } from '@beecount/web-features'
import { dictionaries } from './i18n'
import { readTransactionView } from './hooks/useTransactionView'

const row: WorkspaceTransaction = {
  id: 'first', ledger_id: 'main', ledger_name: 'Daily',
  created_by_email: null, created_by_user_id: null,
  tx_index: 0, tx_type: 'expense', amount: 1234.5, happened_at: '2026-12-20T04:00:00Z',
  note: 'Lunch', category_name: 'Food', category_kind: 'expense',
  account_name: 'Card', from_account_name: null, to_account_name: null,
  tags: null, tags_list: [], attachments: null, currency_code: 'CNY', last_change_id: 1,
}
const receipt = { ...row, tx_type: 'income' as const, id: 'one', amount: 500.05 }
const group = { ...receipt, reimbursement_group: [receipt, { ...receipt, id: 'two', amount: 750.15 }] }
const foreign = { ...row, id: 'foreign', amount: 198.25, currency_code: 'USD', native_amount: 1377.84 }

function table(rows: WorkspaceTransaction[], hideAmounts = false) {
  return renderToStaticMarkup(<LocaleProvider dictionaries={dictionaries}>
    <TransactionTable currency="CNY" rows={rows} selectionMode={false}
      onSelect={vi.fn()} onToggleSelect={vi.fn()} onSort={vi.fn()} hideAmounts={hideAmounts} />
  </LocaleProvider>)
}

describe('desktop transactions', () => {
  it('keeps grouped reimbursements out of individual selection and uses the full total', () => {
    const html = table([group, row])
    expect(html).toContain('1,250.20')
    expect(html).not.toContain('500.05')
    expect(html.match(/role="checkbox"/g)).toHaveLength(1)
    expect(html).toContain('1,234.50')
    expect(html).toContain('aria-sort="none"')
  })
  it('sorts by ledger value without mutating pagination snapshots or changing ties', () => {
    const rows = [{ ...foreign, native_amount: null, id: 'missing' }, foreign, row, group, { ...row, id: 'tie' }]
    expect(orderTransactionPage(rows, 'CNY', 'descending').map(r => r.id)).toEqual(['foreign','one','first','tie','missing'])
    expect(orderTransactionPage(rows, 'CNY', 'ascending').map(r => r.id)).toEqual(['first','tie','one','foreign','missing'])
    expect(orderTransactionPage(rows, 'CNY', 'none')).toBe(rows)
    expect(rows[0].id).toBe('missing')
  })
  it('masks amounts consistently for desktop and touch including group and converted amounts', () => {
    const rows = [row, group, foreign]
    const list = renderToStaticMarkup(<LocaleProvider dictionaries={dictionaries}>
      <TransactionList items={rows} hideAmounts ledgerCurrencyFor={() => 'CNY'} />
    </LocaleProvider>)
    for (const html of [table(rows, true), list]) {
      expect(html.match(/••••••/g)).toHaveLength(3)
      expect(html).not.toMatch(/1,234\.50|1,250\.20|198\.25|1,377\.84|500\.05/)
    }
  })
  it('falls back to the table when no preference, an invalid preference or disabled storage is encountered', () => {
    try {
      for (const value of [null, 'stale', 'list', 'dense']) {
        vi.stubGlobal('localStorage', { getItem: () => value })
        expect(readTransactionView('view')).toBe(value === 'list' || value === 'dense' ? value : 'table')
      }
      vi.stubGlobal('localStorage', { getItem: () => { throw new Error('disabled') } })
      expect(readTransactionView('view')).toBe('table')
    } finally { vi.unstubAllGlobals() }
  })
})
