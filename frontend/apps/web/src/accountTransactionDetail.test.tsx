import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiError, deleteTransaction, type ReadLedger, type WorkspaceTransaction } from '@beecount/api-client'
import { LocaleProvider } from '@beecount/ui'
import { TransactionList } from '@beecount/web-features'
import { AccountDetailDialog } from './components/dialogs/AccountDetailDialog'
import { CategoryDetailDialog } from './components/dialogs/CategoryDetailDialog'
import { TagDetailDialog } from './components/dialogs/TagDetailDialog'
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

  it('紧凑流水的编辑和删除独占网格单元，只读行不预留操作列', () => {
    const render = (canManage: boolean) => renderToStaticMarkup(
      <LocaleProvider dictionaries={dictionaries}>
        <TransactionList variant="compact" items={[{
          ...tx, tx_type: 'expense', category_name: '交通', account_name: '蚂蚁花呗', amount: 226,
        }]} canManage={canManage} onSelect={vi.fn()} onEdit={vi.fn()} onDelete={vi.fn()} />
      </LocaleProvider>,
    )
    const editable = render(true)
    expect(editable).toMatch(/class="grid [^"]*bc-compact-actions"/)
    expect(editable).toMatch(/>蚂蚁花呗<\/span><\/div><div class="bc-row-actions [^"]*col-start-2/)
    expect(editable.match(/bc-row-actions/g)).toHaveLength(1)
    expect(render(false)).not.toMatch(/bc-compact-actions|bc-row-actions/)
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
    expect(html).toContain('data-transaction-day=')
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

describe('账户流水日卡', () => {
  const local = (day: number, hour: number) => new Date(2026, 0, day, hour, 15, 42).toISOString()
  const expense = { ...tx, tx_type: 'expense' as const, amount: 11.15, happened_at: local(1, 0) }
  const previous = { ...expense, id: 'previous', amount: 7.25, happened_at: local(0, 23) }
  const render = (items: WorkspaceTransaction[], options: { hasMore?: boolean; hideAmounts?: boolean; showTransactionTime?: boolean } = {}) =>
    renderToStaticMarkup(
      <LocaleProvider dictionaries={dictionaries}>
        <TransactionList items={items} dayCards={{ currency: 'CNY' }} {...options} />
      </LocaleProvider>,
    )
  const headers = (markup: string) => markup.match(/<header.*?<\/header>/g) ?? []

  it('按本地自然日跨年分卡，保留跨账本同 ID，并按偏好单独显示时间', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date(2026, 0, 1, 12))
      const rows = [{ ...expense, ledger_id: 'other', happened_at: local(1, 2) }, expense, previous]
      const html = render(rows)
      expect(html.match(/data-transaction-day="[^"]+"/g)).toEqual([
        'data-transaction-day="2026-01-01"', 'data-transaction-day="2025-12-31"',
      ])
      expect(headers(html)[0]).toContain('today')
      expect(headers(html)[0]).toContain('22.30')
      expect(headers(html)[1]).toContain('yesterday')
      expect(headers(html)[1]).toContain('2025-12-31')
      expect(html.match(/<li>/g)).toHaveLength(3)
      expect(html).not.toContain('02:15:42')
      const timed = render(rows, { showTransactionTime: true })
      expect(timed).toContain('02:15:42')
      expect(timed).not.toContain('2026-01-01 02:15:42')
    } finally {
      vi.useRealTimers()
    }
  })

  it('分页跨日只显示已完整加载的小计，同一天追加后仅有一张卡', () => {
    const unfinished = headers(render([expense, previous], { hasMore: true }))
    expect(unfinished[0]).toContain('11.15')
    expect(unfinished[1]).not.toContain('7.25')
    const complete = headers(render([expense, previous, { ...previous, id: 'last', amount: 0.05 }]))
    expect(complete).toHaveLength(2)
    expect(complete[1]).toContain('7.30')
  })

  it('按原币分别汇总，排除转账和不计收支，隐藏时不泄露小计', () => {
    const rows = [
      expense, { ...expense, id: 'usd', currency_code: 'USD', amount: 5, native_amount: 35 },
      { ...expense, id: 'excluded', amount: 99, exclude_from_stats: true },
      { ...tx, id: 'transfer', happened_at: expense.happened_at },
    ]
    const [heading] = headers(render(rows))
    expect(heading).toContain('11.15')
    expect(heading).toContain('5.00')
    expect(heading).not.toMatch(/16\.15|35\.00|99\.00|135\.00/)
    const hidden = render(rows, { hideAmounts: true })
    expect(hidden).toContain('••••••')
    expect(hidden).not.toMatch(/11\.15|5\.00|35\.00|99\.00|135\.00/)
  })

  it('批量报销在卡内保留一行，各成员只计一次', () => {
    const first = { ...expense, tx_type: 'income' as const, amount: 0.1, exclude_from_stats: true,
      financial_details: { settlement_kind: 'reimbursement_receipt' as const, original_transaction_id: 'a',
        reimbursable: false, discount_minor: 0, fee_minor: 0, fee_mode: 'added' as const } }
    const group = { ...first, reimbursement_group: [first, { ...first, id: 'second', amount: 0.2 }] }
    const html = render([group], { showTransactionTime: true })
    expect(html.match(/<li>/g)).toHaveLength(1)
    expect(headers(html)[0]).toMatch(/Reimbursement [^<]*<span[^>]*>0\.30/)
    expect(headers(html)[0]).not.toContain('text-income')
    expect(html).toContain('00:15:42')
    expect(html).not.toContain('2026-01-01 00:15:42')
  })
})

describe('分类和标签详情的日卡与交易操作', () => {
  const today = new Date(2002, 0, 2, 8).toISOString()
  const yesterday = new Date(2002, 0, 1, 23).toISOString()
  const category = {
    id: 'food', name: '餐饮', kind: 'expense' as const, level: 1, sort_order: 0,
    icon: null, icon_type: null, parent_name: null, last_change_id: 1, ledger_id: null,
    ledger_name: null, created_by_user_id: null, created_by_email: null,
  }
  const child = { ...category, id: 'meal', name: '三餐', level: 2, parent_sync_id: 'food' }
  const split: WorkspaceTransaction = {
    ...tx, tx_type: 'expense' as const, category_id: 'meal', category_name: '三餐',
    amount: 100, currency_code: 'USD', native_amount: 710, happened_at: today,
    financial_details: {
      reimbursable: false, discount_minor: 0, fee_minor: 0, fee_mode: 'added',
      splits: [
        { category_id: 'meal', category_name: '三餐', amount_minor: 8000 },
        { category_id: 'ride', category_name: '交通', amount_minor: 2000 },
      ],
      refund_category_id: 'meal',
    },
    settlement_totals: { refund_minor: 1000, reimbursement_minor: 0 },
  }
  const ledgers = [{ ledger_id: 'travel', currency: 'CNY' }, { ledger_id: 'other', currency: 'EUR' }] as ReadLedger[]
  const headers = (markup: string) => markup.match(/<header.*?<\/header>/g) ?? []
  const common = {
    ledgers, currency: 'CNY', scope: 'all' as const, onScopeChange: vi.fn(), onClose: vi.fn(),
    onLoadMore: vi.fn(), tags: [], loading: false,
  }
  const renderCategory = (items: WorkspaceTransaction[], directOnly = false) => renderToStaticMarkup(
    <LocaleProvider dictionaries={dictionaries}>
      <CategoryDetailDialog {...common} category={category} allCategories={[category, child]}
        statsTransactions={items} statsLoading={false} statsTruncated={false} directOnly={directOnly}
        transactions={items} total={items.length} offset={items.length} onEdit={vi.fn()} />
    </LocaleProvider>,
  )
  const renderTag = (items: WorkspaceTransaction[], total = items.length) => renderToStaticMarkup(
    <LocaleProvider dictionaries={dictionaries}>
      <TagDetailDialog {...common} tag={{ id: 'trip', name: '差旅', color: null, last_change_id: 1 }}
        tagStatsById={{}} transactions={items} total={total} offset={items.length} />
    </LocaleProvider>,
  )

  it('按所选分类含子类、退款和历史汇率计算每天净额，保留交易原币和排除行', () => {
    const rows = [split, { ...split, id: 'excluded', exclude_from_stats: true },
      { ...split, ledger_id: 'other' }, { ...split, id: 'previous', happened_at: yesterday }]
    const html = renderCategory(rows)
    expect(html.match(/data-transaction-day="[^"]+"/g)).toEqual([
      'data-transaction-day="2002-01-02"', 'data-transaction-day="2002-01-01"',
    ])
    for (const heading of headers(html)) {
      expect(heading).toContain('497.00')
      expect(heading).not.toMatch(/100\.00|710\.00|994\.00/)
    }
    expect(html).toContain('USD 90.00')
    expect(html).toContain('≈ CNY 639.00')
    expect(html).toContain(dictionaries.en['detail.category.excluded'])
    expect(headers(renderCategory([split], true))[0]).not.toContain('497.00')
  })

  it('多笔外币部分退款保留折算精度，日小计与分类总额一致', () => {
    const rows = ['a', 'b', 'c'].map(id => ({
      ...split, id, amount: 3, native_amount: 22, financial_details: null,
      settlement_totals: { refund_minor: 100, reimbursement_minor: 0 },
    }))
    const [heading] = headers(renderCategory(rows))
    expect(heading).toContain('44.00')
    expect(heading).not.toContain('44.01')
  })

  it('未结清垫付单列，分类按选中部分的折算余额展示，标签按原币展示', () => {
    const pending = { ...split, exclude_from_stats: true,
      financial_details: { ...split.financial_details!, reimbursable: true },
      settlement_totals: { refund_minor: 1000, reimbursement_minor: 2000 } }
    const html = renderCategory([pending, { ...pending, ledger_id: 'other' }])
    const [heading] = headers(html)
    expect(heading).toMatch(/Pending reimbursements [^<]*<span[^>]*>355\.00/)
    expect(heading).not.toContain('text-expense')
    expect(html).toContain(dictionaries.en['detail.category.excluded'])
    expect(headers(renderCategory([pending], true))[0]).not.toContain('Pending reimbursements')
    expect(headers(renderTag([pending]))[0]).toMatch(/Pending reimbursements \$<span[^>]*>70\.00/)
  })

  it('标签按原币区分跨账本同 ID 流水，旧数据按所属账本补币种，跨页后合并同一天', () => {
    const other = { ...split, ledger_id: 'other', ledger_name: '其他', currency_code: null, native_amount: null, amount: 7, settlement_totals: null }
    const html = renderTag([split, other], 3)
    expect(headers(html)[0]).not.toMatch(/90\.00|100\.00|7\.00/)
    const props = vi.mocked(TransactionList).mock.lastCall![0]
    props.onLoadMore!()
    expect(common.onLoadMore).toHaveBeenCalledWith('trip', 2)
    props.onSelect!(other)
    expect(dispatchOpenDetailTx).toHaveBeenLastCalledWith(other)
    const complete = renderTag([split, other, { ...split, id: 'last', amount: 1, settlement_totals: null }])
    const headings = headers(complete)
    expect(headings).toHaveLength(1)
    expect(headings[0]).toContain('91.00')
    expect(headings[0]).toContain('7.00')
    expect(headings[0]).not.toMatch(/98\.00|101\.00|710\.00/)
    expect(complete).toContain('其他')
  })

  it('隐藏金额同时遮住统计、日小计、原币和分类计入额', () => {
    vi.stubGlobal('localStorage', { getItem: (key: string) => key.startsWith('beecount.hideAmounts:') ? '1' : null })
    for (const html of [renderCategory([split]), renderTag([split])]) {
      expect(html).toContain('••••••')
      expect(html).not.toMatch(/497\.00|100\.00|710\.00|90\.00|639\.00/)
    }
  })

  it('按每行所属账本显示操作，同 ID 只读流水只可查看详情', () => {
    const edit = vi.fn()
    const remove = vi.fn()
    const actions = detailTransactionActions([
      { ledger_id: 'travel', role: 'editor' },
      { ledger_id: 'other', role: 'viewer' },
    ], edit, remove)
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
    expect(headers(html)).toHaveLength(1)
    expect(headers(html)[0]).toContain('270.00')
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
