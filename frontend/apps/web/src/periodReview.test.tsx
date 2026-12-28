import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  reconciliation, undoImportBatch, type ImportHistoryDetail, type StatementDetail,
} from '@beecount/api-client'
import { LocaleProvider } from '@beecount/ui'
import { Closing, Followups, parseBalance } from './components/reconciliation/Closing'
import { HistoryRows } from './components/import/ImportHistory'
import { dictionaries } from './i18n'

function render(content: ReactNode) {
  return renderToStaticMarkup(<LocaleProvider dictionaries={dictionaries}>{content}</LocaleProvider>)
}

const detail = {
  bindings: { '0011': 'card' }, currency: 'CNY', processed: 58, total: 58, period_end: '2031-02-28',
  closing_minor: 10000,
  ledger_only: [{ id: 'one', type: 'expense', date: '2031-01-01', amount_minor: 3600, note: 'Taxi' }],
  closing: {
    stamp: 'abc', bank_minor: 10000, ledger_minor: 13600, difference_minor: 3600, pending: 1,
    basis: 'debt', followups: [{ id: 'one', state: 'cross_period', carried: true }], can_close: false,
  },
} as unknown as StatementDetail

afterEach(() => vi.unstubAllGlobals())

describe('月末核对', () => {
  it('银行行处理完成仍单独显示差额、待核笔数和跨期来源', () => {
    const html = render(<Closing data={detail} submit={vi.fn()} inspect={vi.fn()} />)
    expect(html).toContain('+¥36.00')
    expect(html).toContain('To check · 1')
    expect(html).toContain('disabled')
    const marks = render(<Followups data={detail} submit={vi.fn()} />)
    expect(marks).toContain('Taxi')
    expect(marks).toContain(dictionaries.en['recon.close.carried'])
    expect(marks).toContain('value="cross_period" selected')
  })

  it('无余额时不默认核平，校验手填的金额精度和正负号', () => {
    const data = { ...detail, closing_minor: null, closing: { ...detail.closing!, bank_minor: null, difference_minor: null } }
    const html = render(<Closing data={data} submit={vi.fn()} inspect={vi.fn()} />)
    expect(html).toContain(dictionaries.en['recon.close.unknown'])
    expect(parseBalance('')).toBeNull()
    expect(parseBalance('0')).toBe(0)
    expect(parseBalance('-123.40')).toBe(-12340)
    expect(parseBalance('12.519')).toBeUndefined()
    expect(parseBalance('5e5')).toBeUndefined()
  })

  it('标记快照已失效并保留重开入口', () => {
    const data = { ...detail, closing: { ...detail.closing!, stale: true,
      snapshot: { stamp: 'old', bank_minor: 10000, ledger_minor: 10000, closed_at: '2031-02-28T12:00:00Z' } } }
    const html = render(<Closing data={data} submit={vi.fn()} inspect={vi.fn()} />)
    expect(html).toContain(dictionaries.en['recon.close.stale'])
    expect(html).toContain(dictionaries.en['recon.close.reopen'])
  })

  it('按版本和确认快照写入', async () => {
    const fetch = vi.fn().mockResolvedValue(Response.json(detail))
    vi.stubGlobal('fetch', fetch)
    await reconciliation.closing('token', 'sid', 5, 'abc', { action: 'mark', state: 'wrong_card', tx_id: 'one' })
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({
      version: 5, stamp: 'abc', action: 'mark', state: 'wrong_card', tx_id: 'one',
    })
  })
})

describe('普通导入回看', () => {
  it('展示已修改和受保护的行，撤销只传已预览的批次、摘要和笔数', async () => {
    const batch = { batch_id: 512, preview_id: 'abc', eligible: 1, undone: false,
      rows: ['edited', 'linked', 'eligible'].map((undo_state, i) => ({
        source_row_number: i + 2, transaction_id: 'tx-' + i, undo_state, action: 'create',
      })) } as ImportHistoryDetail
    const html = render(<HistoryRows detail={batch} />)
    expect(html).toContain('L2')
    expect(html).toContain('tx-1')
    expect(html).toContain(dictionaries.en['import.history.edited'])
    expect(html).toContain(dictionaries.en['import.history.linked'])
    expect(html).toContain(dictionaries.en['import.history.eligible'])
    const fetch = vi.fn().mockResolvedValue(Response.json(batch))
    vi.stubGlobal('fetch', fetch)
    await undoImportBatch('token', 'book', batch)
    expect(fetch.mock.calls[0][0]).toContain('/import/history/book/512/undo')
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ preview_id: 'abc', count: 1 })
  })
})
