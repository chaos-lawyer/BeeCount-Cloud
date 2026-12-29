import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, deleteTransaction, type WorkspaceTransaction } from '@beecount/api-client'
import { LocaleProvider } from '@beecount/ui'
import { TransactionList } from '@beecount/web-features'
import { AccountDetailDialog } from './components/dialogs/AccountDetailDialog'
import { CategoryDetailDialog } from './components/dialogs/CategoryDetailDialog'
import { dictionaries } from './i18n'
import { localizeError } from './i18n/errors'
import { detailTransactionActions, loadDetailRange } from './lib/detailTransactions'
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

const tx: WorkspaceTransaction = {
  id: 'repayment', ledger_id: 'travel', ledger_name: '旅行',
  created_by_user_id: null, created_by_email: null,
  tx_index: 0, tx_type: 'transfer', amount: 135, happened_at: '2026-10-10T02:48:00Z',
  note: '还款', category_name: null, category_kind: null, account_name: null,
  from_account_id: 'bank', from_account_name: '银行卡',
  to_account_id: 'credit', to_account_name: '信用卡',
  tags: null, tags_list: [], attachments: null, last_change_id: 1,
}

afterEach(() => vi.unstubAllGlobals())

describe('账户详情中的交易行', () => {
  it('空账户可以记第一笔，隐藏或无可写账本时不显示记账入口', () => {
    const render = (hidden: boolean, onNewTransaction?: () => void) =>
      renderToStaticMarkup(
        <LocaleProvider dictionaries={dictionaries}>
          <AccountDetailDialog
            account={{ id: 'cash', name: '钱包', account_type: 'cash', currency: 'CNY',
              initial_balance: 0, last_change_id: 1, hidden }}
            scope="all" transactions={[]} tags={[]} total={0} offset={0} loading={false}
            onScopeChange={vi.fn()} onClose={vi.fn()} onLoadMore={vi.fn()}
            onNewTransaction={onNewTransaction}
          />
        </LocaleProvider>,
      )
    const label = dictionaries.en['accounts.button.record']
    expect(render(false, vi.fn())).toContain(label)
    expect(render(false)).not.toContain(label)
    expect(render(true, vi.fn())).not.toContain(label)
  })

  it.each(['current', 'all'] as const)('按原账本和交易身份打开详情 (%s)', (scope) => {
    const edit = vi.fn()
    const remove = vi.fn()
    const actions = detailTransactionActions([{ ledger_id: 'travel', role: 'owner' }], edit, remove)
    const loadMore = vi.fn()
    const html = renderToStaticMarkup(
      <LocaleProvider dictionaries={dictionaries}>
        <AccountDetailDialog
          account={{ id: 'bank', name: '银行卡', account_type: 'bank_card', currency: 'CNY', initial_balance: 0, last_change_id: 1 }}
          scope={scope} onScopeChange={vi.fn()} onClose={vi.fn()} onLoadMore={loadMore}
          transactions={[tx]} transactionActions={actions} total={2} offset={1} tags={[]} loading={false}
        />
      </LocaleProvider>,
    )
    expect(html).toMatch(/<li><div role="button" tabindex="0"/)
    const props = vi.mocked(TransactionList).mock.lastCall![0]
    expect(html).toContain(dictionaries.en['common.delete'])
    expect(html).toContain(dictionaries.en['common.edit'])
    props.onEdit!(props.items[0])
    props.onDelete!(props.items[0])
    expect(edit).toHaveBeenCalledWith(tx)
    expect(remove).toHaveBeenCalledWith(tx)
    props.onLoadMore!()
    expect(loadMore).toHaveBeenCalledWith('bank', 1)
    props.onSelect!(props.items[0])
    expect(dispatchOpenDetailTx).toHaveBeenLastCalledWith(tx)
  })
})

describe('分类详情中的交易操作', () => {
  it('按每行所属账本显示操作，同 ID 只读流水只可查看详情', () => {
    const edit = vi.fn()
    const remove = vi.fn()
    const actions = detailTransactionActions([
      { ledger_id: 'travel', role: 'editor' },
      { ledger_id: 'other', role: 'viewer' },
    ], edit, remove)
    const category = {
      id: 'food', name: '餐饮', kind: 'expense' as const, level: 1, sort_order: 0,
      icon: null, icon_type: null, parent_name: null, last_change_id: 1, ledger_id: null,
      ledger_name: null, created_by_user_id: null, created_by_email: null,
    }
    const food = {
      ...tx, tx_type: 'expense' as const, category_id: 'food', category_name: '餐饮', note: '午餐',
      happened_at: '2001-09-04T04:15:00Z',
    }
    const viewer = { ...food, ledger_id: 'other', ledger_name: '只读' }
    const html = renderToStaticMarkup(
      <LocaleProvider dictionaries={dictionaries}>
        <CategoryDetailDialog
          category={category} allCategories={[category]} currency="CNY"
          statsTransactions={[food, viewer]} statsLoading={false} statsTruncated={false}
          scope="all" onScopeChange={vi.fn()} onClose={vi.fn()} onLoadMore={vi.fn()} onEdit={vi.fn()}
          transactions={[food, viewer]} transactionActions={actions} total={2} offset={2} tags={[]} loading={false}
        />
      </LocaleProvider>,
    )
    const rows = html.match(/<li><div role="button".*?<\/li>/g)!
    expect(rows).toHaveLength(2)
    expect(rows[0]).toContain(dictionaries.en['common.edit'])
    expect(rows[0]).toContain(dictionaries.en['common.delete'])
    expect(rows[1]).not.toContain('<button')
    const props = vi.mocked(TransactionList).mock.lastCall![0]
    for (const row of [...props.items, { ...food, ledger_id: null }]) {
      props.onEdit!(row)
      props.onDelete!(row)
    }
    props.onSelect!(viewer)
    expect(dispatchOpenDetailTx).toHaveBeenLastCalledWith(viewer)
    expect(edit.mock.calls).toEqual([[food]])
    expect(remove.mock.calls).toEqual([[food]])
  })

  it('保持加载范围，删除导致结果减少后不再追加旧记录', async () => {
    const fetchPage = vi.fn(async (offset: number, limit: number) => ({
      items: [{ ...tx, id: String(offset) }], total: 2, offset, limit,
    }))
    const result = await loadDetailRange(0, 3000, fetchPage, () => true)
    expect(result?.items.map((row) => row.id)).toEqual(['0', '1'])
    expect(result?.total).toEqual(2)
    expect(fetchPage.mock.calls).toEqual([[0, 2000], [1, 2000]])
    expect(await loadDetailRange(0, 3000, fetchPage, () => false)).toBeNull()
    expect(fetchPage).toHaveBeenCalledTimes(3)
  })

  it('删除时将原交易 revision 与账本版本分别提交，旧服务端不传单笔版本', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({}))
      .mockResolvedValueOnce(Response.json({}))
    vi.stubGlobal('fetch', fetch)
    await deleteTransaction('test', 'travel', 'id/1', 13, 8)
    await deleteTransaction('test', 'travel', 'id/2', 14)
    const [url, init] = fetch.mock.calls[0]
    expect(url).toMatch(/ledgers\/travel\/transactions\/id%2F1$/)
    expect(init.method).toBe('DELETE')
    expect(JSON.parse(init.body)).toEqual({ base_change_id: 13, expected_revision: 8 })
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ base_change_id: 14 })
    const err = new ApiError('stale', { status: 409, code: 'REVISION_CONFLICT' })
    expect(localizeError(err, (key) => key)).toBe('error.REVISION_CONFLICT')
  })
})
