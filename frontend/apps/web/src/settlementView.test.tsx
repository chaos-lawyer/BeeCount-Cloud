import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fetchWorkspaceTransactions, type ReadLedger, type WorkspaceTransaction } from '@beecount/api-client'
import { LocaleProvider, ToastProvider } from '@beecount/ui'
import { formatTransactionTime, reimbursementAmount, TransactionList } from '@beecount/web-features'

import { SettlementRecords } from './components/dialogs/SettlementLinks'
import { TransactionDetailDialog } from './components/dialogs/TransactionDetailDialog'
import { dictionaries } from './i18n'
import { followSettlement, loadSettlementTarget } from './lib/settlementNavigation'
import { withSettlements } from './local/query'

vi.mock('./context/AuthContext', () => ({ useToken: () => 'test', useAuth: () => ({ sessionUserId: 'test' }) }))
vi.mock('@beecount/ui', async (original) => ({
  ...await original<typeof import('@beecount/ui')>(),
  DialogContent: 'div',
}))

const expense: WorkspaceTransaction = {
  id: 'expense', ledger_id: 'business', ledger_name: 'Business',
  created_by_email: null, created_by_user_id: null,
  tx_index: 0, tx_type: 'expense', amount: 12.30, happened_at: '2025-03-20T04:00:00Z',
  note: 'Original note', category_name: 'Transit', category_kind: 'expense',
  account_name: 'Card', from_account_name: null, to_account_name: null,
  tags: null, tags_list: [], attachments: null, currency_code: 'CNY', last_change_id: 1,
}

function receipt(id: string, amount: number, refund = false): WorkspaceTransaction {
  return {
    ...expense, id, amount, tx_type: 'income', account_name: 'Checking', category_name: null,
    happened_at: '2026-02-15T04:00:00Z', note: 'Cash receipt ' + id,
    financial_details: {
      reimbursable: false, discount_minor: 0, fee_minor: 0, fee_mode: 'added',
      settlement_kind: refund ? 'refund' : 'reimbursement_receipt',
      original_transaction_id: expense.id + id,
    },
    settlement_original: { ...expense, id: expense.id + id, note: 'Trip ' + id },
  }
}

const one = receipt('1', 0.1)
const two = receipt('2', 0.2)
const group = { ...one, reimbursement_group: [one, two] }
const refund = receipt('3', 12.3, true)

function render(content: ReactNode) {
  return renderToStaticMarkup(<LocaleProvider dictionaries={dictionaries}><ToastProvider>{content}</ToastProvider></LocaleProvider>)
}

afterEach(() => vi.unstubAllGlobals())

describe('报销清单和退款金额', () => {
  it('本机新交易同步前不允许用临时 ID 挂接收款', () => {
    const actions = { onClose: vi.fn(), onEdit: vi.fn(), onDelete: vi.fn() }
    const local = render(<TransactionDetailDialog tx={{ ...expense, id: 'local:pending' }} {...actions} />)
    expect(local).not.toContain(dictionaries.en['recording.registerRefund'])
    const saved = render(<TransactionDetailDialog tx={expense} {...actions} />)
    expect(saved).toContain(dictionaries.en['recording.registerRefund'])
  })

  it('合计按分相加，合并行不会把首笔当作可操作的交易', () => {
    const members = Array.from({ length: 37 }, (_, i) => receipt(String(i), i === 0 ? 93.64 : 36.91))
    const tx = { ...members[0], reimbursement_group: members }
    expect(reimbursementAmount(members)).toBe(1422.4)
    const html = render(<TransactionList items={[tx]} onSelect={vi.fn()} onEdit={vi.fn()} onDelete={vi.fn()} />)
    expect(html).toContain('Reimbursements (37)')
    expect(html).toContain('1,422.40')
    expect(html).not.toContain('93.64')
    expect(html.match(/<li>/g)).toHaveLength(1)
    expect(html).not.toContain(dictionaries.en['common.edit'])
    expect(html).not.toContain(dictionaries.en['common.delete'])
    expect(html).not.toContain('Cash receipt 0')
  })

  it('清单展示每笔到账时间、金额、原支出及跨月信息', () => {
    const html = render(<TransactionDetailDialog tx={group} onClose={vi.fn()} onEdit={vi.fn()} onDelete={vi.fn()} />)
    expect(html).toContain('Reimbursement list')
    expect(html.match(/text-\[#6443a0\] dark:text-\[#d6bdff\]/g)).toHaveLength(3)
    expect(html).not.toContain('text-income')
    expect(html).toContain('0.30')
    expect(html).toContain('0.10')
    expect(html).toContain('0.20')
    expect(html).toContain('Cash receipt 1')
    expect(html).toContain('Cash receipt 2')
    expect(html).toContain('Trip 1')
    expect(html).toContain('Trip 2')
    expect(html.match(/Original expense/g)).toHaveLength(2)
    expect(html).toContain('2026-02')
    expect(html).toContain('2025-03')
    expect(html).not.toContain(dictionaries.en['common.delete'])
  })

  it('报销清单仅对所属账本的可写成员提供整批修改，保留单笔入口', () => {
    const actions = { onClose: vi.fn(), onEdit: vi.fn(), onDelete: vi.fn(), onBatchSaved: vi.fn() }
    const ledger = { ledger_id: group.ledger_id, role: 'owner' } as ReadLedger
    const label = dictionaries.en['batchReimbursement.edit']
    for (const role of ['owner', 'editor'] as const) {
      const html = render(<TransactionDetailDialog tx={group} ledger={{ ...ledger, role }} canManage {...actions} />)
      expect(html).toContain(label)
      expect(html).toContain('Cash receipt 1')
      expect(html).not.toContain(dictionaries.en['common.delete'])
    }
    expect(render(<TransactionDetailDialog tx={group} ledger={ledger} canManage={false} {...actions} />)).not.toContain(label)
    expect(render(<TransactionDetailDialog tx={group} ledger={{ ...ledger, role: 'viewer' }} canManage {...actions} />)).not.toContain(label)
    expect(render(<TransactionDetailDialog tx={group} ledger={{ ...ledger, ledger_id: 'other' }} canManage {...actions} />)).not.toContain(label)
    expect(render(<TransactionDetailDialog tx={refund} ledger={ledger} canManage {...actions} />)).not.toContain(label)
  })

  it('退款、报销清单及其原支出分别使用各自的本地日期，保留独立的关联交易入口', () => {
    const actions = { onClose: vi.fn(), onEdit: vi.fn(), onDelete: vi.fn(), onAddForDate: vi.fn() }
    const label = (iso: string) => 'aria-label="' +
      dictionaries.en['transactions.addForDate'].replace('{date}', formatTransactionTime(iso, 'date')) + '"'
    for (const [tx, count] of [[group, 2], [refund, 1]] as const) {
      const html = render(<TransactionDetailDialog tx={tx} {...actions} />)
      expect(html.split(label(tx.happened_at))).toHaveLength(count + 1)
      expect(html.split(label(expense.happened_at))).toHaveLength(count + 1)
      expect(html).not.toMatch(/<button[^>]*>(?:(?!<\/button>).)*<button/)
      expect(html).toContain('Original expense · Transit')
    }
    const missing = render(<TransactionDetailDialog tx={{ ...refund, settlement_original: null }} {...actions} />)
    expect(missing).not.toContain(label(expense.happened_at))
    expect(missing).toContain('Original expense')
  })

  it('金额隐藏时详情、折算、优惠、手续费、分摊、报销清单及原交易的标记都不含明文金额', () => {
    vi.stubGlobal('localStorage', { getItem: (key: string) => key === 'beecount.hideAmounts:test' ? '1' : null })
    const actions = { onClose: vi.fn(), onEdit: vi.fn(), onDelete: vi.fn() }
    const payment = { ...expense, native_amount: 88.65, financial_details: {
      ...one.financial_details!, discount_minor: 102, fee_minor: 413,
      splits: [{ category_id: 'food', category_name: 'Food', amount_minor: 1230 }],
      shares: [{ name: 'Ada', amount_minor: 967 }, { name: 'Leo', amount_minor: 263 }],
    } }
    const html = render(<>
      <TransactionDetailDialog tx={payment} {...actions} />
      <TransactionDetailDialog tx={group} {...actions} />
      <SettlementRecords hideAmounts original={expense} onOpen={vi.fn()} summary={{
        original_transaction_id: expense.id, original_amount_minor: 1230, received_minor: 230,
        remaining_minor: 1000, excess_minor: 0, reimbursable: true, reimbursement_closed: false,
        receipts: [{ id: 'refund', kind: 'refund', happened_at: one.happened_at, received_minor: 230, applied_minor: 230, excess_minor: 0 }],
      }} />
    </>)
    expect(html).toContain('••••••')
    expect(html).toContain('Ada')
    expect(html).toContain('Original expense · Transit')
    expect(html).not.toMatch(/12\.30|88\.65|1\.02|4\.13|9\.67|2\.63|0\.[123]0|2\.30|10\.00/)
  })

  it('在备注优先和只读模式下也保留退款标签、到账金额和可追溯的原支出', () => {
    const list = render(<TransactionList items={[one, refund]} onSelect={vi.fn()} noteDisplayMode="note" />)
    expect(list).toContain('Reimbursement · Transit')
    expect(list).toContain('Refund · Transit')
    expect(list).toContain('+12.30')
    const detail = render(<TransactionDetailDialog tx={refund} canManage={false}
      onClose={vi.fn()} onEdit={vi.fn()} onDelete={vi.fn()} />)
    expect(detail).toContain('Refund · Transit')
    expect(detail).toContain('Original expense · Transit')
    expect(detail).toContain('Trip 3')
    expect(detail).not.toContain(dictionaries.en['common.delete'])
    const missing = render(<TransactionList items={[{ ...refund, settlement_original: expense }]} />)
    expect(missing).not.toContain('Transit')
  })

  it('跨期多次退款按同账本原单累计，撤销退款恢复实付，原单和退款流水保留原值', () => {
    const original = { ...expense, amount: 85 }
    const later = (id: string, amount: number) => ({
      ...refund, id, amount,
      financial_details: { ...refund.financial_details!, original_transaction_id: original.id },
    })
    const first = later('r1', 10.01)
    const second = later('r2', 9.99)
    const [net, receipt] = withSettlements([
      original, first, second, { ...later('r3', 60), ledger_id: 'another' },
    ])
    const list = render(<TransactionList items={[net]} />)
    expect(list).toContain('-65.00')
    expect(list).not.toContain('-85.00')
    expect(net.amount).toBe(85)
    expect(render(<TransactionList items={[receipt]} />)).toContain('+10.01')
    const [partial] = withSettlements([net, first])
    expect(render(<TransactionList items={[partial]} />)).toContain('-74.99')
    expect(render(<TransactionList items={withSettlements([partial])} />)).toContain('-85.00')
  })

  it('原支出只扣退款，报销到账单独列明', () => {
    const original = {
      ...expense, settlement_totals: { refund_minor: 230, reimbursement_minor: 1000 },
    }
    const list = render(<TransactionList items={[original]} />)
    expect(list).toContain('-10.00')
    expect(list).not.toContain('-12.30')
    expect(list).toContain('Refunded')
    expect(list).toContain('2.30')
    expect(list).toContain('Reimbursed')
    expect(list).toContain('10.00')
    const complete = render(<TransactionList items={[{
      ...expense, settlement_totals: { refund_minor: 1230, reimbursement_minor: 0 },
    }]} />)
    expect(complete).toContain('Fully refunded')
    const records = (onAddForDate?: (day: string) => void) =>
      render(<SettlementRecords original={expense} onOpen={vi.fn()} onAddForDate={onAddForDate} summary={{
        original_transaction_id: expense.id, original_amount_minor: 1230, received_minor: 1230,
        remaining_minor: 0, excess_minor: 0, reimbursable: true, reimbursement_closed: false,
        receipts: [
          { id: 'refund', kind: 'refund', happened_at: one.happened_at, received_minor: 230, applied_minor: 230, excess_minor: 0 },
          { id: 'receipt', kind: 'reimbursement_receipt', happened_at: two.happened_at, received_minor: 1000, applied_minor: 1000, excess_minor: 0 },
        ],
      }} />)
    const html = records()
    expect(html.match(/<button/g)).toHaveLength(2)
    const writable = records(vi.fn())
    expect(writable.match(/<button/g)).toHaveLength(4)
    expect(writable).not.toMatch(/<button[^>]*>(?:(?!<\/button>).)*<button/)
    expect(html).toContain('Refund')
    expect(html).toContain('Reimbursement')
    expect(html).toContain('+¥2.30')
    expect(html).toContain('+¥10.00')
  })
})

describe('按交易 ID 在同一账本内追溯', () => {
  it('先合并再分页，查看原单时无分页、筛选和合并干扰', async () => {
    const fetch = vi.fn().mockImplementation(() => Promise.resolve(Response.json([expense])))
    vi.stubGlobal('fetch', fetch)
    await fetchWorkspaceTransactions('token', { groupReimbursements: true, limit: 1, offset: 5 })
    expect(fetch.mock.calls[0][0]).toContain('group_reimbursements=true')
    const target = { kind: 'expense', id: expense.id } as const
    expect(await loadSettlementTarget('token', expense.ledger_id, target)).toMatchObject(expense)
    const query = new URL(fetch.mock.calls[1][0], 'https://local.invalid').searchParams
    expect(Object.fromEntries(query)).toEqual({ ledger_id: 'business', tx_sync_id: 'expense', limit: '1' })
    expect(await loadSettlementTarget('token', 'other', target)).toBeNull()
    expect(await loadSettlementTarget('token', expense.ledger_id, { ...target, id: 'missing' })).toBeNull()
  })

  it('到账与原账单的关联改变时拒绝跳转', async () => {
    const fetch = vi.fn().mockImplementation(() => Promise.resolve(Response.json([refund])))
    vi.stubGlobal('fetch', fetch)
    const target = { id: refund.id, kind: 'refund', originalId: 'expense3' } as const
    expect(await loadSettlementTarget('token', expense.ledger_id, target)).toMatchObject(refund)
    expect(await loadSettlementTarget('token', expense.ledger_id, { ...target, originalId: 'expense1' })).toBeNull()
    expect(await loadSettlementTarget('token', expense.ledger_id, { ...target, kind: 'reimbursement_receipt' })).toBeNull()
  })

  it('组行与第一笔到账使用相同 ID 仍可返回，反复查看原单不会无限叠加', () => {
    const history = followSettlement([group], one)
    expect(history).toEqual([group, one])
    const original = { ...expense, id: 'expense1' }
    expect(followSettlement([...history, original], one)).toEqual(history)
    expect(followSettlement([group, original, one], original)).toEqual([group, original])
  })
})
