import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import type { WorkspaceTransaction } from '@beecount/api-client'
import { LocaleProvider } from '@beecount/ui'
import { defaultFinancialDetails, orderTransactionPage, TransactionDateButton, TransactionList, TransactionsPanel, TransactionTable, txDefaults } from '@beecount/web-features'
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
  it.each([
    ['credit_card', {}, 'recording.repayment'],
    ['credit_card', { is_repayment: false }, 'enum.txType.transfer'],
    ['cash', { is_repayment: true }, 'recording.repayment'],
    ['credit_card', { debt_kind: 'collect' as const }, 'recording.debt.collect'],
  ] as const)('shows %s %o with the full transfer route in table and account views', (to_account_type, flags, key) => {
    const transfer = { ...row, tx_type: 'transfer' as const, to_account_type, category_name: '转账',
      from_account_name: 'Bank', to_account_name: 'Card', to_account_id: 'card',
      financial_details: { ...defaultFinancialDetails, ...flags } }
    const list = renderToStaticMarkup(<LocaleProvider dictionaries={dictionaries}>
      <TransactionList items={[transfer]} currentAccountId="card" variant="compact" />
    </LocaleProvider>)
    for (const html of [table([transfer]), list]) {
      expect(html).toContain(dictionaries.en[key])
      expect(html).toContain('Bank → Card')
    }
  })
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

const category = {
  id: 'food', name: 'Food', kind: 'expense' as const, icon: 'restaurant', icon_type: 'material',
  level: null, sort_order: null, parent_name: null, last_change_id: 0,
}

function presentations(tx: WorkspaceTransaction, hideAmounts = false) {
  const props = { categories: [category], hideAmounts }
  return [
    table([tx], hideAmounts),
    ...(['default', 'compact'] as const).map(variant => renderToStaticMarkup(
      <LocaleProvider dictionaries={dictionaries}>
        <TransactionList {...props} items={[tx]} variant={variant} />
      </LocaleProvider>
    )),
  ]
}

describe('退款后原单的列表金额', () => {
  const original = { ...row, amount: 85, category_name: '医疗' }
  const refunded = (refund_minor: number) => ({
    ...original, settlement_totals: { refund_minor, reimbursement_minor: 0 },
  })

  it('桌面、普通和紧凑列表只扣已退金额，隐藏时不显示实付和退款', () => {
    const partial = refunded(2000)
    for (const html of presentations(partial)) {
      expect(html).toMatch(/>[−-]65\.00</)
      expect(html).toContain('Refunded')
      expect(html).not.toContain('85.00')
    }
    for (const html of presentations(partial, true)) {
      expect(html).toContain('••••••')
      expect(html).not.toMatch(/85\.00|65\.00|20\.00/)
    }
  })

  it.each([8500, 9000])('全退或超额退款 %i 分时显示 0.00，不出现负零', minor => {
    for (const html of presentations(refunded(minor))) {
      expect(html).toContain('Fully refunded')
      expect(html).toContain('>0.00<')
      expect(html).not.toMatch(/[−-]0\.00/)
    }
  })

  it.each([[72.35, '65.12'], [72.349, '65.11']])('折算快照 %s 先扣除退款再按分四舍五入', (native_amount, expected) => {
    const tx = { ...refunded(100), currency_code: 'USD', amount: 10, native_amount }
    expect(table([tx])).toContain('≈ CNY ' + expected)
  })

  it('外币按原单汇率折算实付，排序使用显示值，原始金额和汇率快照不变', () => {
    const partial = { ...refunded(500), currency_code: 'USD', amount: 24, native_amount: 174 }
    const list = renderToStaticMarkup(<LocaleProvider dictionaries={dictionaries}>
      <TransactionList items={[partial]} ledgerCurrencyFor={() => 'CNY'} />
    </LocaleProvider>)
    for (const html of [table([partial]), list]) {
      expect(html).toMatch(/[−-]USD 19\.00/)
      expect(html).toContain('≈ CNY 137.75')
      expect(html).not.toContain('174.00')
    }
    const middle = { ...row, id: 'middle', amount: 145 }
    expect(orderTransactionPage([middle, partial], 'CNY', 'ascending')[0]).toBe(partial)
    expect(partial).toMatchObject({ amount: 24, native_amount: 174 })
    expect(table([{ ...partial, native_amount: null }])).toContain(dictionaries.en['transactions.unconverted'])
  })
})

describe('账单颜色和账户位置', () => {
  const transfer = { ...row, tx_type: 'transfer' as const, category_name: null,
    from_account_name: 'Bank', to_account_name: 'Cash', account_name: null }
  function settlement(settlement_kind: 'refund' | 'reimbursement_receipt'): WorkspaceTransaction {
    return { ...receipt, financial_details: {
      settlement_kind, original_transaction_id: row.id, reimbursable: false,
      discount_minor: 0, fee_minor: 0, fee_mode: 'added',
    } }
  }

  const advance = { ...row, financial_details: {
    reimbursable: true, discount_minor: 0, fee_minor: 0, fee_mode: 'added' as const,
  } }
  const partial = { ...advance, settlement_totals: { reimbursement_minor: 1000, refund_minor: 10 } }
  const paid = { ...advance, settlement_totals: { reimbursement_minor: 120000, refund_minor: 3450 } }
  const closed = { ...advance, financial_details: { ...advance.financial_details, reimbursement_closed: true } }

  it.each([
    ['待报销垫付', advance, 'text-[#205da1] dark:text-[#91caff]'],
    ['部分报销', partial, 'text-[#205da1] dark:text-[#91caff]'],
    ['报销退款合计结清', paid, 'text-muted-foreground'],
    ['主动关闭报销', closed, 'text-muted-foreground'],
    ['支出', row, 'text-expense'],
    ['收入', receipt, 'text-income'],
    ['转账', transfer, 'text-foreground'],
    ['退款', settlement('refund'), 'text-muted-foreground'],
    ['报销到账', settlement('reimbursement_receipt'), 'text-[#6443a0] dark:text-[#d6bdff]'],
    ['合并报销', group, 'text-[#6443a0] dark:text-[#d6bdff]'],
  ] as const)('%s 的图标与金额在表格、列表和弹窗中同色', (_, tx, color) => {
    for (const html of presentations(tx)) {
      const icon = html.match(/<(?:span|svg)[^>]*aria-hidden="true"[^>]*>/)?.[0]
      const amount = html.match(/<span class="[^"]*">(?:<span class="[^"]*text-inherit[^"]*">)?[+−⇄¥0-9-][^<]*[.][0-9]{2}</)?.[0]
      expect(icon).toContain(color)
      expect(amount).toContain(color)
    }
  })

  it('每日小计使用和明细一致的收支色，金额隐藏时不显示小计和交易色', () => {
    const summary = (hideAmounts: boolean) => renderToStaticMarkup(<LocaleProvider dictionaries={dictionaries}>
      <TransactionList items={[row, receipt]} dayCards={{ currency: 'CNY' }} hideAmounts={hideAmounts} />
    </LocaleProvider>)
    const heading = summary(false).split('</header>')[0]
    expect(heading).toMatch(/text-expense[^>]*>[^<]*<span[^>]*text-inherit[^>]*>1,234\.50/)
    expect(heading).toMatch(/text-income[^>]*>[^<]*<span[^>]*text-inherit[^>]*>500\.05/)
    expect(summary(true)).not.toMatch(/text-income|text-expense|1,234\.50|500\.05/)
    for (const tx of [row, receipt, group, advance, partial, closed, settlement('refund'), settlement('reimbursement_receipt')]) {
      for (const html of presentations(tx, true)) {
        expect(html).toContain('••••••')
        expect(html).not.toMatch(/text-income|text-expense|#6443a0|#205da1/)
      }
    }
  })

  it('账户紧跟金额，隐藏模式也保留账户、转账路径和多账户说明', () => {
    const different = { ...group, reimbursement_group: [receipt, { ...receipt, id: 'other', account_name: 'Cash' }] }
    for (const [tx, name] of [[row, 'Card'], [transfer, 'Bank → Cash'],
      [different, dictionaries.en['settlementView.multipleAccounts']]] as const) {
      for (const hide of [false, true]) {
        for (const html of presentations(tx, hide)) {
          const amount = html.indexOf(hide ? '••••••' : tx === different ? '1,000.10' : '1,234.50')
          expect(amount).toBeGreaterThan(-1)
          expect(html.indexOf('title="' + name + '"')).toBeGreaterThan(amount)
          expect(html).not.toContain('· ' + name)
          if (hide) expect(html).not.toMatch(/1,000\.10|1,234\.50|500\.05/)
        }
      }
    }
  })

  it('自定义分类图片仍使用原图，账单不保留空的账户列', () => {
    const props = { categories: [{ ...category, icon_type: 'custom', icon: '/images/custom.png' }] }
    const html = renderToStaticMarkup(<LocaleProvider dictionaries={dictionaries}>
      <TransactionList {...props} items={[row]} />
      <TransactionTable {...props} currency="CNY" rows={[row]} selectionMode={false} />
    </LocaleProvider>)
    expect(html.match(/src="\/images\/custom.png"/g)).toHaveLength(2)
    expect(html).not.toContain('>' + dictionaries.en['transactions.table.account'] + '</th>')
    expect(html).not.toMatch(/text-(amber|violet|teal)-[789]00/)
  })
})

describe('日期标题的普通支出与报销', () => {
  const advance = { ...row, id: 'advance', amount: 23.60, financial_details: {
    ...defaultFinancialDetails, reimbursable: true,
  }, settlement_totals: { refund_minor: 300, reimbursement_minor: 700 } }
  const received: WorkspaceTransaction = { ...receipt, amount: 7, exclude_from_stats: true, financial_details: {
    ...defaultFinancialDetails, settlement_kind: 'reimbursement_receipt', original_transaction_id: advance.id,
  } }
  const closed = { ...advance, id: 'closed', financial_details: { ...advance.financial_details, reimbursement_closed: true } }
  function heading(items: WorkspaceTransaction[], partial = false, hidden = false) {
    const html = renderToStaticMarkup(<LocaleProvider dictionaries={dictionaries}>
      <TransactionTable rows={items} currency="CNY" selectionMode={false} hideAmounts={hidden}
        dayRange={{ previous: partial, next: false }} />
    </LocaleProvider>)
    return html.match(/<th scope="rowgroup".*?<\/th>/)?.[0] ?? ''
  }

  it('退款抵减原单，待报销只计剩余，到账单列，跨页及隐藏时不泄露金额', () => {
    const items = [
      { ...row, amount: 130.20, settlement_totals: { refund_minor: 300, reimbursement_minor: 0 } },
      { ...advance, exclude_from_stats: true }, received,
      { ...row, id: 'excluded', amount: 999, exclude_from_stats: true },
    ]
    const summary = heading(items)
    expect(summary).toMatch(/text-expense[^>]*>Expense [^<]*<span[^>]*>127\.20/)
    expect(summary).toMatch(/#205da1[^>]*>Pending reimbursements [^<]*<span[^>]*>13\.60/)
    expect(summary).toMatch(/#6443a0[^>]*>Reimbursement [^<]*<span[^>]*>7\.00/)
    expect(summary).not.toMatch(/text-income|23\.60|130\.20|999\.00/)
    for (const html of [heading(items, true), heading(items, false, true)]) {
      expect(html).not.toMatch(/127\.20|13\.60|7\.00|#205da1|#6443a0/)
    }
  })

  it('结清不足只记自付，已报满或超额均无余额，关闭后遵守统计排除', () => {
    const summary = heading([
      closed, { ...closed, id: 'excluded', exclude_from_stats: true },
      { ...advance, id: 'paid', settlement_totals: { refund_minor: 360, reimbursement_minor: 2000 } },
      { ...advance, id: 'overpaid', settlement_totals: { refund_minor: 360, reimbursement_minor: 2100 } },
    ])
    expect(summary).toMatch(/text-expense[^>]*>Expense [^<]*<span[^>]*>13\.60/)
    expect(summary).not.toMatch(/Pending reimbursements|23\.60|text-income/)
  })

  it('折叠前后按原币逐笔拆分报销冲抵和超额收入，退款只计超额', () => {
    const one = { ...received, currency_code: 'USD', native_amount: 50.4, settlement_excess_native: 7.2 }
    const two = { ...one, id: 'two', amount: 8.25, native_amount: 59.4, settlement_excess_native: 0 }
    const refund = { ...one, id: 'refund', settlement_excess_native: 1.8,
      financial_details: { ...one.financial_details!, settlement_kind: 'refund' as const } }
    const items = [{ ...one, reimbursement_group: [one, two] }, refund, advance]
    const summary = heading(items)
    expect(summary).toBe(heading([one, two, refund, advance]))
    expect(summary).toMatch(/Reimbursement \$<span[^>]*>14\.25/)
    expect(summary).toMatch(/Income \$<span[^>]*>1\.25/)
    expect(summary).toMatch(/Pending reimbursements [^<]*<span[^>]*>13\.60/)
    expect(summary).not.toContain('text-expense')
  })
})

describe('桌面交易明细按本地自然日分组', () => {
  const rows = [row, receipt, { ...row, id: 'previous', amount: 3 }].map((entry, i) => ({
    ...entry, happened_at: new Date(2026, 0, i < 2 ? 2 : 1, 12 - i, 30).toISOString(),
  }))
  const render = (previous = false, next = false, sorted = false, hide = false) => renderToStaticMarkup(
    <LocaleProvider dictionaries={dictionaries}>
      <TransactionTable rows={rows} dayRange={{ previous, next }} currency="CNY" selectionMode={false}
        hideAmounts={hide} showTransactionTime={!sorted} order={sorted ? 'ascending' : 'none'} />
    </LocaleProvider>,
  )
  const headers = (html: string) => html.match(/<th scope="rowgroup".*?<\/th>/g) ?? []
  it('同日一组，日小计包含当天收支，时间只显示一次', () => {
    const html = render()
    expect(html.match(/data-transaction-day="[^"]+"/g)).toEqual([
      'data-transaction-day="2026-01-02"', 'data-transaction-day="2026-01-01"',
    ])
    expect(headers(html)[0]).toContain('1,234.50')
    expect(headers(html)[0]).toContain('500.05')
    expect(headers(html)[1]).toContain('3.00')
    expect(html).toContain('12:30:00')
  })
  it('跨页日不误报小计，隐藏金额后不显示日小计或交易金额', () => {
    expect(headers(render(true))[0]).not.toContain('1,234.50')
    expect(headers(render(false, true))[1]).not.toContain('3.00')
    expect(render(false, false, false, true)).not.toMatch(/1,234\.50|500\.05|3\.00/)
  })
  it('金额排序恢复单笔日期，维持原有排名', () => {
    const html = render(false, false, true)
    expect(headers(html)).toHaveLength(0)
    expect(html).toContain('2026-01-01')
    expect(html.indexOf('1,234.50')).toBeLessThan(html.indexOf('500.05'))
  })
})

describe('窄屏交易明细的按日小计', () => {
  const day = (date: number) => new Date(2024, 3, date, 9, 30).toISOString()
  const rows = [
    { ...row, id: 'newest', amount: 9.15, happened_at: day(3) },
    { ...row, amount: 127.20, happened_at: day(2) },
    { ...row, id: 'advance', amount: 13.60, happened_at: day(2),
      financial_details: { ...defaultFinancialDetails, reimbursable: true } },
    { ...row, id: 'oldest', amount: 5.12, happened_at: day(1) },
  ]
  function render(page: number, total: number, hideAmounts = false) {
    return renderToStaticMarkup(<LocaleProvider dictionaries={dictionaries}>
      <TransactionsPanel transactionCurrency="CNY" rows={rows} total={total} page={page} pageSize={rows.length}
        form={txDefaults()} dialogOpen={false} canWrite accounts={[]} tags={[]} categories={[]}
        writeLedgerId="main" ledgerOptions={[]} onAddForDate={vi.fn()} showTransactionTime hideAmounts={hideAmounts}
        onWriteLedgerIdChange={vi.fn()} onPageChange={vi.fn()} onPageSizeChange={vi.fn()}
        onFormChange={vi.fn()} onDialogOpenChange={vi.fn()} onSave={vi.fn()} onUploadAttachment={vi.fn()}
        onReset={vi.fn()} onReload={vi.fn()} onPreviewAttachment={vi.fn()} resolveAttachmentPreviewUrl={vi.fn()}
        onEdit={vi.fn()} onDelete={vi.fn()} />
    </LocaleProvider>)
  }
  const headers = (html: string) => html.match(/<header.*?<\/header>/g) ?? []
  it('分页中间页仅完整日期显示支出和待报销，快捷记账和逐笔时间保留', () => {
    const html = render(2, 10)
    const groups = headers(html)
    expect(groups).toHaveLength(3)
    expect(groups[0]).not.toContain('9.15')
    expect(groups[1]).toMatch(/Expense [^<]*<span[^>]*>127\.20/)
    expect(groups[1]).toMatch(/Pending reimbursements [^<]*<span[^>]*>13\.60/)
    expect(groups[1]).toContain(dictionaries.en['transactions.addForDate'].replace('{date}', '2024-04-02'))
    expect(groups[2]).not.toContain('5.12')
    expect(html.match(/09:30:00/g)).toHaveLength(4)
  })
  it('单页完整日期均显示小计，隐藏金额后保留日期但不泄露数字', () => {
    const groups = headers(render(1, 4))
    expect(groups[0]).toContain('9.15')
    expect(groups[2]).toContain('5.12')
    const hidden = render(1, 4, true)
    expect(headers(hidden)).toHaveLength(3)
    expect(hidden).not.toMatch(/127\.20|13\.60|9\.15|5\.12/)
  })
})

describe('交易日期快速记账', () => {
  const tx = { ...row, happened_at: new Date(2023, 0, 1, 0, 5).toISOString() }
  const grouped = { ...group, happened_at: tx.happened_at, reimbursement_group: [
    { ...receipt, happened_at: tx.happened_at }, { ...receipt, id: 'two', happened_at: tx.happened_at },
  ] }
  const items = [tx, grouped]
  const label = dictionaries.en['transactions.addForDate'].replace('{date}', '2023-01-01')
  function renderDates(byDay: boolean, selectionMode = false, onAddForDate?: (day: string) => void) {
    const props = { selectionMode, onAddForDate, showTransactionTime: true, onSelect: vi.fn() }
    const dayRange = { previous: true, next: false }
    return [
      <TransactionTable {...props} rows={items} currency="CNY" dayRange={dayRange} order={byDay ? 'none' : 'ascending'} />,
      <TransactionList {...props} items={items} variant="compact" dayCards={byDay ? { currency: 'CNY' } : undefined} />,
    ].map(element => renderToStaticMarkup(<LocaleProvider dictionaries={dictionaries}>{element}</LocaleProvider>))
  }
  it('分组按本地日显示一个可操作标题，行内时间保留原功能', () => {
    for (const html of renderDates(true, false, vi.fn())) {
      expect(html.split(`aria-label="${label}"`)).toHaveLength(2)
      expect(html).toContain('dateTime="2023-01-01"')
      expect(html.match(/>00:05:00</g)).toHaveLength(2)
    }
  })
  it('排序和紧凑列表分别为单笔交易与合并报销提供日期按钮，不嵌套行按钮', () => {
    for (const html of renderDates(false, false, vi.fn())) {
      expect(html.split(`aria-label="${label}"`)).toHaveLength(3)
      expect(html.match(/>2023-01-01<\/button> 00:05:00/g)).toHaveLength(2)
      expect(html).not.toMatch(/<button[^>]*>(?:(?!<\/button>).)*<button/)
    }
  })
  it.each([true, false])('只读视图和批量选择保持原有操作，按日分组 %s', byDay => {
    for (const html of [...renderDates(byDay), ...renderDates(byDay, true, vi.fn())]) {
      expect(html).not.toContain(label)
      expect(html).toContain('2023-01-01')
    }
  })
  it.each(['', '2023-02-29', '1999-12-31', '2999-01-01'])('不可记账日期保留原有文字 %s', day => {
    const html = renderToStaticMarkup(<LocaleProvider dictionaries={dictionaries}>
      <TransactionDateButton day={day} onAddForDate={vi.fn()}>Date</TransactionDateButton>
    </LocaleProvider>)
    expect(html).toBe('Date')
  })
})
