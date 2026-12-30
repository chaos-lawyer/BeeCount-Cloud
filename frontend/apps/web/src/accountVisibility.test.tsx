import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorkspaceAccount, WorkspaceTransaction } from '@beecount/api-client'
import { LocaleProvider } from '@beecount/ui'
import { AccountsPanel, accountDefaults, computeCreditCardStatementFromRows } from '@beecount/web-features'
import { AccountDetailDialog } from './components/dialogs/AccountDetailDialog'
import { dictionaries } from './i18n'

vi.mock('./context/AuthContext', () => ({
  useAuth: () => ({ sessionUserId: 'owner', profileMe: null }),
}))
// Keep dialog content in the server-rendered markup instead of a Radix portal.
vi.mock('@beecount/ui', async (original) => ({
  ...await original<typeof import('@beecount/ui')>(), DialogContent: 'div',
}))
afterEach(() => vi.unstubAllGlobals())

const wallet: WorkspaceAccount = {
  id: 'wallet', name: 'Wallet', currency: 'CNY', account_type: 'cash', initial_balance: 0,
  balance: 511.23, income_total: 523.55, expense_total: 12.32, tx_count: 2, last_change_id: 1,
  ledger_id: null, ledger_name: null, created_by_user_id: null, created_by_email: null,
}
const card: WorkspaceAccount = {
  ...wallet, id: 'card', name: 'Visa', account_type: 'credit_card', balance: -124.55,
  credit_limit: 745, billing_day: 5, payment_due_day: 23,
}
const payment: WorkspaceTransaction = {
  id: 'payment', ledger_id: 'travel', ledger_name: 'Travel', created_by_user_id: null, created_by_email: null,
  tx_index: 0, tx_type: 'transfer', amount: 75.45, happened_at: new Date(2031, 2, 6).toISOString(),
  note: 'Repayment', category_name: null, category_kind: null, account_name: null,
  from_account_id: 'wallet', from_account_name: 'Wallet', to_account_id: 'card', to_account_name: 'Visa',
  tags: null, tags_list: [], attachments: null, last_change_id: 1,
}
const statement = computeCreditCardStatementFromRows({
  accountSyncId: 'card', initialBalance: 0, billingDay: 5, paymentDueDay: 23, now: new Date(2031, 2, 25),
  transactions: [
    { account_id: 'card', tx_type: 'expense', amount: 200, happened_at: new Date(2031, 1, 10).toISOString() },
    payment,
  ],
})!

it('信用卡摘要和流水共用滚动区，额度默认折叠，记账与核对固定在底栏', () => {
  const html = renderToStaticMarkup(
    <LocaleProvider dictionaries={dictionaries}>
      <AccountDetailDialog account={card} creditStatement={statement}
        scope="all" onScopeChange={vi.fn()} onClose={vi.fn()} onLoadMore={vi.fn()} onNewTransaction={vi.fn()}
        transactions={[payment]} total={1} offset={1} tags={[]} loading={false} />
    </LocaleProvider>,
  )
  const [body, footer] = html.split('<footer')
  expect(body.match(/overflow-(?:y-)?auto/g)).toHaveLength(1)
  const panelId = body.match(/aria-controls="([^"]+)" aria-expanded="false"/)?.[1]
  expect(panelId).toBeTruthy()
  const [summary, details] = body.split(`id="${panelId}" hidden=""`)
  expect(summary).toContain('124.55 CNY')
  expect(summary).toContain('Due date passed 2d ago')
  expect(summary).not.toContain('745.00')
  expect(details).toContain('745.00')
  expect(body).toContain('data-transaction-day=')
  expect(footer).toContain(dictionaries.en['accounts.button.record'])
  expect(footer).toContain('/app/reconciliation?account=card')
})

describe('资产金额隐私', () => {
  it('桌面每组三列，即使只有一个账户也保留列宽和分组标题', () => {
    const html = renderToStaticMarkup(
      <LocaleProvider dictionaries={dictionaries}>
        <AccountsPanel canManage form={accountDefaults()} hideCurrencyCards rows={[wallet]}
          onFormChange={vi.fn()} onEdit={vi.fn()} onSave={vi.fn()} onReset={vi.fn()} />
      </LocaleProvider>,
    )
    expect(html).toContain('sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4')
    expect(html.match(/<article/g)).toHaveLength(1)
    expect(html).toContain('aria-expanded="true"')
  })

  it('资产列表的信用卡、收支和隐藏账户小计保留完整金额和分位', () => {
    vi.stubGlobal('window', { localStorage: { getItem: () => 'zh-CN' } })
    const rows: WorkspaceAccount[] = [
      { ...card, credit_limit: 83_000, balance: -10_883.79 },
      { ...wallet, income_total: 105_234.52, expense_total: 104_723.29 },
      { ...wallet, id: 'old', name: 'Old', balance: 23_456.78, hidden: true },
    ]
    const html = renderToStaticMarkup(
      <LocaleProvider dictionaries={dictionaries}>
        <AccountsPanel canManage form={accountDefaults()} hideCurrencyCards rows={rows}
          creditStatements={{ card: { ...statement, remainingDue: 10_120.34 } }}
          onFormChange={vi.fn()} onEdit={vi.fn()} onSave={vi.fn()} onReset={vi.fn()} />
      </LocaleProvider>,
    )
    for (const amount of ['¥10,120.34', '83,000.00', '10,883.79', '72,116.21', '105,234.52', '104,723.29', '23,456.78']) {
      expect(html).toContain(`>${amount}<`)
    }
    expect(html).not.toContain('万')
  })

  it('日常净额、隐藏区与正余额环图各按其范围计入，大额保留到分', () => {
    vi.stubGlobal('window', { localStorage: { getItem: () => 'zh-CN' } })
    const rows: WorkspaceAccount[] = [
      { ...wallet, name: '日常现金', balance: 123_456.78 },
      { ...wallet, name: '日常透支', id: 'negative', account_type: 'bank_card', balance: -4_567.89 },
      { ...wallet, name: '代管现金', id: 'excluded', balance: 987_654.32, exclude_from_total: true },
      { ...wallet, name: '旧现金', id: 'hidden', balance: 41_000.01, hidden: true },
      { ...wallet, name: '旧代管', id: 'both', balance: 64_000.54, hidden: true, exclude_from_total: true },
      { ...wallet, name: '投资', id: 'fund', account_type: 'investment', balance: 70_000.35 },
      { ...card, balance: -30_000.22 },
    ]
    const html = renderToStaticMarkup(
      <LocaleProvider dictionaries={dictionaries}>
        <AccountsPanel canManage form={accountDefaults()} rows={rows}
          onFormChange={vi.fn()} onEdit={vi.fn()} onSave={vi.fn()} onReset={vi.fn()} />
      </LocaleProvider>,
    )
    const group = html.split('日常资金')[1].split('</button>')[0]
    const hidden = html.split('已隐藏(2)')[1].split('</button>')[0]
    expect(group).toContain('>118,888.89<')
    expect(hidden).toContain('>41,000.01<')
    for (const section of [group, hidden]) expect(section).not.toContain('含不计入')
    // 可见的排除项仍保留自身余额，但不参与组内占比的分子或分母。
    const tiles = html.match(/<article\b.*?<\/article>/gs) ?? []
    const tile = (name: string) => tiles.find(part => part.includes(name))
    expect(tile('日常现金')).toContain('100%')
    expect(tile('代管现金')).toContain('987,654.32')
    expect(tile('代管现金')).toContain('不计入')
    expect(tile('代管现金')).not.toContain('%')
    expect(html.split('正余额资产')[1].split('<ul')[0]).toContain('>234,457.14<')
    expect(html).toContain('>164,456.79<') // 现金构成含隐藏账户
    for (const total of ['¥229,889.25', '¥30,000.22', '¥199,889.03']) expect(html).toContain(`>${total}<`)
    expect(html).not.toMatch(/64,000\.54|105,000\.55|万/)
  })

  it('分币种明细的净值、资产、负债和环图金额均显示完整数字', () => {
    vi.stubGlobal('window', { localStorage: { getItem: () => 'zh-CN' } })
    const rows: WorkspaceAccount[] = [
      { ...wallet, balance: 67_890.12 },
      { ...wallet, id: 'foreign', name: '外币现金', currency: 'USD', balance: 345_678.91 },
      { ...card, currency: 'USD', balance: -12_345.67 },
    ]
    const html = renderToStaticMarkup(
      <LocaleProvider dictionaries={dictionaries}>
        <AccountsPanel canManage form={accountDefaults()} rows={rows}
          onFormChange={vi.fn()} onEdit={vi.fn()} onSave={vi.fn()} onReset={vi.fn()} />
      </LocaleProvider>,
    )
    for (const total of ['¥67,890.12', '$333,333.24', '$345,678.91', '$12,345.67']) expect(html).toContain(`>${total}<`)
    const totals = html.split('正余额资产').slice(1).map(part => part.split('<ul')[0])
    expect(totals).toHaveLength(2)
    expect(totals[0]).toContain('>$345,678.91<')
    expect(totals[1]).toContain('>¥67,890.12<')
    expect(html).not.toContain('万')
  })

  it('隐藏分币种总额、构成、组小计、已隐藏账户、信用卡应还和还款金额', () => {
    const render = (hideAmounts: boolean) => renderToStaticMarkup(
      <LocaleProvider dictionaries={dictionaries}>
        <AccountsPanel
          hideAmounts={hideAmounts} canManage form={accountDefaults()}
          rows={[wallet, card, { ...wallet, id: 'old', name: 'Old', currency: 'USD', balance: 98.72, hidden: true }]}
          creditStatements={{ card: statement }}
          onFormChange={vi.fn()} onEdit={vi.fn()} onSave={vi.fn()} onReset={vi.fn()}
        />
      </LocaleProvider>,
    )
    const visible = render(false)
    const hidden = render(true)
    for (const value of ['511.23', '523.55', '12.32', '98.72', '745.00', '124.55', '200.00', '75.45', '620.45', 'conic-gradient']) {
      expect(visible).toContain(value)
      expect(hidden).not.toContain(value)
    }
    expect(hidden).toContain('••••••')
    expect(hidden).toContain('Wallet')
    expect(hidden).toContain('Visa')
    expect(hidden).not.toMatch(/width:[^"]*%|>\d+(?:\.\d+)?%/)
  })

  it.each([wallet, card])('账户详情 $name 使用当前用户的隐藏设置，覆盖流水和信用卡分配输入框', (account) => {
    const render = (hidden: boolean) => {
      vi.stubGlobal('localStorage', { getItem: (key: string) => hidden && key === 'beecount.hideAmounts:owner' ? '1' : null })
      return renderToStaticMarkup(
        <LocaleProvider dictionaries={dictionaries}>
          <AccountDetailDialog account={account} creditStatement={statement}
            scope="all" onScopeChange={vi.fn()} onClose={vi.fn()} onLoadMore={vi.fn()}
            transactions={[payment]} total={1} offset={1} tags={[]} loading={false} />
        </LocaleProvider>,
      )
    }
    const visible = render(false)
    const hidden = render(true)
    const values = account === card
      ? ['124.55', '200.00', '745.00', '620.45', '16.7%', 'value="75.45"']
      : ['511.23', '523.55', '12.32']
    for (const value of [...values, '75.45']) {
      expect(visible).toContain(value)
      expect(hidden).not.toContain(value)
    }
    expect(hidden).toContain('••••••')
    expect(hidden).toContain('Repayment')
  })
})
