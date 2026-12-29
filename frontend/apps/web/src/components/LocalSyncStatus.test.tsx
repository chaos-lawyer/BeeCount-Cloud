import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { WorkspaceTransaction } from '@beecount/api-client'
import { LocaleProvider, ToastProvider } from '@beecount/ui'
import { dictionaries } from '../i18n'
import { getLocalSync, useLocalSync, type Operation } from '../local/store'
import { confirmDiscardOnLogout, LocalSyncStatus, PendingChange } from './LocalSyncStatus'

vi.mock('../local/store', () => ({ getLocalSync: vi.fn(), useLocalSync: vi.fn() }))
vi.mock('./AmountVisibility', () => ({ useAmountVisibility: () => [false] }))

const initial = { online: true, syncing: false, unavailable: false, failed: false, lastSync: 123, operations: [] }
const change: Operation = {
  id: 'pending', ledgerId: 'id', ledgerName: 'Travel', target: 'tx', method: 'PATCH', created: 123,
  body: { base_change_id: 1, amount: 123.45, note: 'Local adjustment 999', tx_type: 'expense' },
}
const conflict: Operation = {
  ...change, error: 'REVISION_CONFLICT',
  current: {
    amount: 456.78, note: 'Remote adjustment 888', revision: 4, tx_type: 'expense',
  } as WorkspaceTransaction,
}

function renderItem(op: Operation, hidden = false) {
  return renderToStaticMarkup(<LocaleProvider dictionaries={dictionaries}>
    <ToastProvider>
      <PendingChange op={op} hidden={hidden} busy={false} online />
    </ToastProvider>
  </LocaleProvider>)
}

describe('local sync status', () => {
  beforeEach(() => vi.stubGlobal('window', { localStorage: { getItem: () => 'en' } }))
  afterEach(() => vi.unstubAllGlobals())

  it.each([
    [initial, 'ready'], [{ syncing: true }, 'syncing'], [{ online: false }, 'offline'],
    [{ failed: true }, 'failed'], [{ operations: [change] }, 'queued'],
    [{ operations: [conflict], failed: true }, 'attention'], [{ unavailable: true }, 'unavailable'],
  ] as const)('labels the compact header control for %o', (status, key) => {
    vi.mocked(useLocalSync).mockReturnValue({ ...initial, ...status, operations: 'operations' in status ? [...status.operations] : [] })
    const html = renderToStaticMarkup(<LocaleProvider dictionaries={dictionaries}><LocalSyncStatus /></LocaleProvider>)
    expect(html).toContain('aria-label="Sync status · ' + dictionaries.en['localSync.' + key])
    expect(html).not.toContain('Local adjustment')
  })

  it('shows both versions only for a resolvable conflict and distinguishes overwriting from deleting', () => {
    const html = renderItem(conflict)
    for (const value of ['Travel', '123.45', '456.78', 'Local adjustment', 'Remote adjustment', 'Use local version']) {
      expect(html).toContain(value)
    }
    expect(renderItem({ ...conflict, method: 'DELETE' })).toContain('Delete anyway')
    expect(renderItem({ ...conflict, current: null })).not.toContain('Use local version')
    expect(renderItem({ ...conflict, current: undefined })).not.toContain('Use local version')
    const denied = renderItem({ ...conflict, error: 'PERMISSION_DENIED' })
    expect(denied).not.toContain('Remote adjustment')
    expect(denied).not.toContain('Use local version')
    expect(denied).toContain('Discard local change')
  })

  it('masks both amounts and balance notes in privacy mode', () => {
    const html = renderItem(conflict, true)
    expect(html.match(/••••••/g)).toHaveLength(2)
    expect(html).not.toMatch(/123\.45|456\.78|999|888/)
  })

  it('does not silently discard pending writes on manual logout', () => {
    const confirm = vi.fn(() => false)
    vi.stubGlobal('window', { confirm })
    vi.stubGlobal('document', { documentElement: { lang: 'zh-TW' } })
    vi.mocked(getLocalSync).mockReturnValue(initial)
    expect(confirmDiscardOnLogout()).toBe(true)
    expect(confirm).not.toHaveBeenCalled()
    vi.mocked(getLocalSync).mockReturnValue({ ...initial, operations: [change] })
    expect(confirmDiscardOnLogout()).toBe(false)
    expect(confirm).toHaveBeenCalledWith(dictionaries['zh-TW']['localSync.logout'])
    confirm.mockReturnValue(true)
    expect(confirmDiscardOnLogout()).toBe(true)
  })
})
