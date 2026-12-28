import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { WorkspaceTransaction } from '@beecount/api-client'
import { LocaleProvider } from '@beecount/ui'
import { TransactionList } from '@beecount/web-features'
import { AccountDetailDialog } from './components/dialogs/AccountDetailDialog'
import { dictionaries } from './i18n'
import { dispatchOpenDetailTx } from './lib/txDialogEvents'

vi.mock('./context/AuthContext', () => ({ useAuth: () => ({ profileMe: null }) }))
vi.mock('./lib/txDialogEvents', () => ({ dispatchOpenDetailTx: vi.fn() }))
// Server rendering skips Radix portals. Keep the real list and transaction rows.
vi.mock('@beecount/ui', async (original) => ({
  ...await original<typeof import('@beecount/ui')>(),
  DialogContent: 'div',
}))
vi.mock('@beecount/web-features', async (original) => {
  const features = await original<typeof import('@beecount/web-features')>()
  return { ...features, TransactionList: vi.fn(features.TransactionList) }
})

describe('账户详情中的交易行', () => {
  it.each(['current', 'all'] as const)('按原账本和交易身份打开详情 (%s)', (scope) => {
    const tx: WorkspaceTransaction = {
      id: 'repayment', ledger_id: 'travel', ledger_name: '旅行',
      created_by_user_id: null, created_by_email: null,
      tx_index: 0, tx_type: 'transfer', amount: 135, happened_at: '2026-10-10T02:48:00Z',
      note: '还款', category_name: null, category_kind: null, account_name: null,
      from_account_id: 'bank', from_account_name: '银行卡',
      to_account_id: 'credit', to_account_name: '信用卡',
      tags: null, tags_list: [], attachments: null, last_change_id: 1,
    }
    const loadMore = vi.fn()
    const html = renderToStaticMarkup(
      <LocaleProvider dictionaries={dictionaries}>
        <AccountDetailDialog
          account={{ id: 'bank', name: '银行卡', account_type: 'bank_card', currency: 'CNY', initial_balance: 0, last_change_id: 1 }}
          scope={scope} onScopeChange={vi.fn()} onClose={vi.fn()} onLoadMore={loadMore}
          transactions={[tx]} total={2} offset={1} tags={[]} loading={false}
        />
      </LocaleProvider>,
    )
    expect(html).toMatch(/<li><div role="button" tabindex="0"/)
    const props = vi.mocked(TransactionList).mock.lastCall![0]
    props.onLoadMore!()
    expect(loadMore).toHaveBeenCalledWith('bank', 1)
    props.onSelect!(props.items[0])
    expect(dispatchOpenDetailTx).toHaveBeenLastCalledWith(tx)
  })
})
