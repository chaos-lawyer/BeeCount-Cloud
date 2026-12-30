import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  ApiError, reconciliation, type StatementDetail, type StatementDrafts,
  type StatementLine, type StatementTx,
} from '@beecount/api-client'
import { LocaleProvider } from '@beecount/ui'
import { dictionaries } from '../../i18n'
import { ReviewRow } from './ReviewRow'
import { LineInfo, MailboxLine } from './Shared'
import { csvTemplate, fileError } from './StatementUpload'
import { emptyRange, selectLines } from './dateFilter'
import {
  bindingOptions, bulkEligible, canCreate, candidateAccess, canQuickLink, claimedByOther, DraftWriter, errorKey, linkDraft, minor, noteOf, onlyNote,
  onTab, reviewDifferences, selectedIds, withDrafts,
} from './reviewModel'

const candidate: StatementTx = {
  id: 'tx', revision: 4, amount_minor: 3200, date: '2026-01-02', type: 'expense',
  note: 'Afternoon', account_id: 'card', account_name: 'Travel', category_name: 'Lunch',
  category_id: 'food', editable: true, reason: 'exact',
}

function row(id: string, partial: Partial<StatementLine> = {}): StatementLine {
  return {
    id, date: '2026-01-02', posted: '2026-01-04', kind: 'expense', amount_minor: 3200,
    last4: '0000', note: 'Cafe', description: 'Cafe & Co', included: true, match: 'exact',
    candidates: [candidate], current_tx: null, draft: null, result: null, stale: false, ...partial,
  }
}

function detail(lines: StatementLine[]): StatementDetail {
  return {
    id: 'item', bank: 'Test Bank', bank_code: 'bank', currency: 'CNY',
    period_start: '2026-01-01', period_end: '2026-01-31', opening_minor: 0,
    closing_minor: 3200, computed_minor: 3200, verified: true, status: 'pending',
    total: lines.length, processed: 0, version: 2, ledger_id: 'test', bindings: { '0000': 'card' },
    uploaded_at: '', accounts: [], categories: [], ledgers: [], ledger_only: [], lines,
  }
}

afterEach(() => { vi.unstubAllGlobals() })

describe('payment statements', () => {
  const income = row('deposit', { kind: 'income', amount_minor: -3200, binding_key: 'Wallet', last4: null,
    time: '12:34:56', candidates: [{ ...candidate, type: 'income' }] })
  const reference = row('neutral', { included: false, kind: 'reference', binding_key: 'Other',
    candidates: [], match: 'reference' })
  const data: StatementDetail = {
    ...detail([income, reference]), format: 'table', bank_code: 'wechat', bank: '微信',
    income_minor: 3200, expense_minor: 0, opening_minor: null, closing_minor: null, computed_minor: null,
    bindings: { Wallet: 'card' }, accounts: [
      { id: 'card', currency: 'CNY', account_type: 'credit_card', name: 'Card', bank_name: null, card_last_four: '0000' },
      { id: 'usd', currency: 'USD', account_type: 'wechat', name: 'Dollar', bank_name: null, card_last_four: null },
      { id: 'wallet', currency: 'CNY', account_type: 'wechat', name: 'Wallet', bank_name: null, card_last_four: null },
    ],
  }

  it('maps only included payment methods, keeping the credit card restriction for bank emails', () => {
    const [card, , wallet] = data.accounts
    expect(bindingOptions(data)).toEqual({ keys: ['Wallet'], accounts: [card, wallet] })
    expect(bindingOptions({ ...detail([row('bank', { binding_key: '0000' })]), accounts: data.accounts }))
      .toEqual({ keys: ['0000'], accounts: [card] })
    expect(canCreate(income)).toBe(true)
    expect(candidateAccess(data, income, income.candidates[0])).toBe('edit')
    expect(canCreate(reference)).toBe(false)
    expect(onTab(reference, 'pending')).toBe(false)
  })

  it('treats a bank binding key as a card suffix in the row and preview', () => {
    const line = row('bank', { binding_key: '0000' })
    const statement = detail([line])
    const table = statement.format === 'table'
    const html = renderToStaticMarkup(<LocaleProvider dictionaries={dictionaries}>
      <ReviewRow line={line} table={table} blocked={false} flush={() => {}} note={() => {}} select={() => {}}/>
      <LineInfo line={line} table={table}/>
    </LocaleProvider>)
    expect(html.match(/(?:尾号|尾號|••) 0000/g)).toHaveLength(2)
  })

  it.each(['reconciled', 'claimed'])('requires explicit review of a %s candidate even on an exact match', reason => {
    const tx = { ...income.candidates[0], reason }
    const line = { ...income, candidates: [tx] }
    expect(candidateAccess(data, line, tx)).toBe(reason === 'reconciled' ? 'link' : 'view')
    expect(candidateAccess(data, line, { ...tx, account_id: 'other' })).toBe('view')
    expect(canCreate(line)).toBe(true)
    expect(canQuickLink(line)).toBe(false)
    expect(onTab(line, 'attention')).toBe(true)
    expect(bulkEligible([line], [line])).toEqual([])
  })

  it('compares statement days, ignoring clocks and falling back to posting only without a transaction day', () => {
    const line = row('late', { time: '23:59:59', candidates: [{ ...candidate, time: '00:00' }] })
    expect(canQuickLink(line)).toBe(true)
    const posted = { ...candidate, date: line.posted }
    const otherDay = { ...line, candidates: [posted] }
    expect(canQuickLink(otherDay)).toBe(false)
    expect(bulkEligible([otherDay], [otherDay])).toEqual([])
    expect(candidateAccess(detail([line]), line, { ...posted, reason: 'reconciled' })).toBe('view')
    expect(candidateAccess(detail([line]), line, { ...posted, reason: 'manual' })).toBe('edit')
    expect(canQuickLink({ ...otherDay, date: null })).toBe(true)
  })

  it('never offers creation or linking for a confirmed platform order', () => {
    const duplicate = { ...income, duplicate_order: true }
    expect(canCreate(duplicate)).toBe(false)
    expect(candidateAccess(data, duplicate, income.candidates[0])).toBe('view')
    expect(bulkEligible([duplicate], [duplicate])).toEqual([])
  })

  it('待对账的交易日和入账日可分别发起新增，已有决定或不可新增的行不显示入口', () => {
    const render = (line: StatementLine, blocked = false) => renderToStaticMarkup(
      <LocaleProvider dictionaries={dictionaries}>
        <ReviewRow line={line} table blocked={blocked} onAddForDate={vi.fn()}
          flush={vi.fn()} note={vi.fn()} select={vi.fn()} />
      </LocaleProvider>,
    )
    const label = dictionaries.en['transactions.addForDate']
    for (const date of [income.date!, income.posted]) {
      expect(render(income)).toContain(label.replace('{date}', date))
    }
    for (const html of [render(income, true), render(reference), render({ ...income, duplicate_order: true }),
      render({ ...income, match: 'unbound' }), render({ ...income, draft: { action: 'link' } }),
      render({ ...income, result: { action: 'create' } })]) {
      expect(html).not.toContain(label.replace('{date}', income.posted))
    }
  })

  it('renders payment method, income sign and transaction time without card wording', () => {
    const html = renderToStaticMarkup(<LocaleProvider dictionaries={dictionaries}>
      <ReviewRow line={income} table blocked={false} flush={() => {}} note={() => {}} select={() => {}}/>
      <LineInfo line={reference} table/>
    </LocaleProvider>)
    expect(html).toContain('12:34:56')
    expect(html).toContain('+¥32.00')
    expect(html).toContain('Wallet')
    expect(html).not.toMatch(/recon\.|尾号|尾號|原消费|原消費|Original purchase|card ending|••|null/)
  })
})

describe('personal statement decisions', () => {
  it('limits the preview and reset to selected dates, preserving notes outside the range', () => {
    const outside = row('old', { date: '2025-12-31', draft: { action: 'ignore', draft_note: 'Tea' } })
    const inside = row('new', { draft: { action: 'link', tx_id: 'tx', draft_note: 'Coffee' } })
    const data = detail([outside, inside])
    const range = { ...emptyRange, from: '2026-01-01' }
    const scoped = selectLines(data.lines, 'date', range, 'desc')
    expect(selectedIds(scoped)).toEqual(['new'])
    const cleared = withDrafts(data, { new: onlyNote(scoped[0]) })
    expect(selectedIds(cleared.lines)).toEqual(['old'])
    expect(cleared.lines[0]).toEqual(outside)
    expect(noteOf(cleared.lines[1])).toBe('Coffee')
  })

  it('shows the posting day in previews and uses it in the main column when the transaction day is absent', () => {
    const line = row('missing', { date: null })
    const html = renderToStaticMarkup(<LocaleProvider dictionaries={dictionaries}>
      <ReviewRow line={line} table={false} blocked={false} flush={() => {}} note={() => {}} select={() => {}}/>
    </LocaleProvider>)
    const preview = renderToStaticMarkup(<LocaleProvider dictionaries={dictionaries}>
      <LineInfo line={row('both')} table={false}/>
    </LocaleProvider>)
    expect(html).toMatch(/<time [^>]*>2026-01-04<\/time>/)
    expect(preview).toContain('2026-01-02')
    expect(preview).toContain('2026-01-04')
    expect(html + preview).not.toContain('recon.')
  })

  it('counts ignored entries and kept differences without counting stale or pending rows', () => {
    const lines = [
      row('one', { result: { action: 'ignore' }, amount_minor: -100 }),
      row('two', { result: { action: 'link' }, amount_minor: 3300, current_tx: candidate }),
      row('three', { result: { action: 'link' }, stale: true, amount_minor: 123 }),
      row('four'),
    ]
    expect(reviewDifferences(lines)).toEqual({ count: 2, amount: 0 })
  })

  it('keeps the original text and match when clearing a note and withdrawing a decision', () => {
    const line = row('one')
    const data = withDrafts(detail([line]), { one: { action: 'update', write_note: true, draft_note: '' } })
    const [first] = data.lines
    expect(noteOf(first)).toBe('')
    expect([first.description, first.note, first.candidates, first.amount_minor])
      .toEqual([line.description, line.note, line.candidates, line.amount_minor])
    const undone = withDrafts(data, { one: onlyNote(first) })
    expect(undone.lines[0].draft).toEqual({ draft_note: '' })
    expect(selectedIds(undone.lines)).toEqual([])
    expect(linkDraft(undone.lines[0], candidate)).toEqual({
      action: 'link', tx_id: 'tx', revision: 4, draft_note: '',
    })
    expect(noteOf(withDrafts(data, { one: { draft_note: null } }).lines[0])).toBe('Cafe')
    expect(noteOf(line)).toBe('Cafe')
  })

  it('excludes stale, duplicate, non-unique and out-of-filter candidates from batch linking', () => {
    const eligible = row('one')
    const other = row('two', { candidates: [{ ...candidate, id: 'another' }] })
    const disputed = row('three', { match: 'multiple' })
    const processed = row('four', { result: { action: 'link', tx_id: candidate.id }, stale: true })
    const reference = row('five', { included: false })
    const staged = row('six', { draft: { action: 'link', tx_id: candidate.id } })
    expect(bulkEligible([eligible, other], [eligible])).toEqual([eligible])
    expect(bulkEligible([eligible, disputed], [eligible])).toEqual([])
    expect(bulkEligible([eligible, processed], [eligible])).toEqual([])
    expect(bulkEligible([eligible, staged], [eligible])).toEqual([])
    expect(claimedByOther([eligible, staged], eligible, 'tx')).toBe(true)
    expect(selectedIds([eligible, staged, reference, processed])).toEqual(['six'])
    expect(onTab(reference, 'reference')).toBe(true)
    expect(onTab(processed, 'processed')).toBe(true)
    expect(onTab(disputed, 'attention')).toBe(true)
  })

  it('escapes statement text and reflects the imported note without creating a decision', () => {
    const line = row('one', { description: '<script>1</script>', draft: { draft_note: 'Tea & cake' } })
    const html = renderToStaticMarkup(<LocaleProvider dictionaries={dictionaries}>
      <ReviewRow line={line} table={false} blocked={false} flush={() => {}} note={() => {}} select={() => {}}/>
    </LocaleProvider>)
    expect(html).toContain('&lt;script&gt;1&lt;/script&gt;')
    expect(html).not.toContain('<script>')
    expect(html).toContain('Tea &amp; cake')
    expect(html).toContain('Afternoon')
    expect(html).not.toContain('recon.')
    expect(selectedIds([line])).toEqual([])
    expect(minor(-3200)).toBe('−¥32.00')
    expect(minor(1, 'CNY', true)).toBe('+¥0.01')
  })
})

describe('draft serialization', () => {
  it('coalesces edits while a save is pending and previews only after all versions are known', async () => {
    const saves: [number, StatementDrafts][] = []
    const writer = new DraftWriter(2, async (version, fields) => {
      saves.push([version, fields])
      return { version: version + 1 }
    })
    writer.put({ item: { draft_note: 'Tea' } })
    const one = writer.flush()
    writer.put({ item: { draft_note: 'Tea for two' }, other: null })
    writer.put({ item: { draft_note: '' } })
    expect(writer.flush()).toBe(one)
    await one
    expect(saves).toEqual([[2, { item: { draft_note: 'Tea' } }], [3, { item: { draft_note: '' }, other: null }]])
    expect(writer.version).toBe(4)
    expect(writer.dirty).toBe(false)
  })

  it('does not replay old writes on 409 or restore notes over already processed rows', async () => {
    const conflict = new ApiError('STALE_VERSION', { status: 409 })
    const save = vi.fn().mockRejectedValue(conflict)
    const writer = new DraftWriter(2, save)
    writer.put({ one: { action: 'update', revision: 4, draft_note: 'Tea' }, two: { draft_note: 'Water' },
      three: { action: 'link', tx_id: 'tx' } }, ['one', 'two'])
    await expect(writer.flush()).rejects.toBe(conflict)
    await expect(writer.flush()).rejects.toBe(conflict)
    expect(save).toHaveBeenCalledTimes(1)
    expect(writer.dirty).toBe(true)
    const changes = writer.recoverNotes(detail([
      row('one', { draft: { action: 'link', tx_id: 'new' } }),
      row('two', { result: { action: 'ignore' } }),
      row('three', { draft: { draft_note: 'Saved in another tab' } }),
    ]))
    expect(changes).toEqual({ one: { draft_note: 'Tea', action: 'link', tx_id: 'new' } })
    expect(errorKey(conflict)).toBe('recon.error.conflict')
  })
})

describe('statement client', () => {
  it('accepts a single supported file up to 5 MiB and provides an Excel-friendly template', () => {
    for (const ext of ['eml', 'ZIP', 'csv', 'xLsX']) {
      expect(fileError({ name: 'example.' + ext, size: 5 * 1024 * 1024 })).toBe('')
    }
    expect(fileError({ name: 'data.csv', size: 0 })).toBe('recon.error.INVALID_STATEMENT')
    expect(fileError({ name: 'data.zip', size: 5 * 1024 * 1024 + 1 })).toBe('recon.error.size')
    expect(fileError({ name: 'data.xls', size: 1 })).toBe('recon.error.INVALID_STATEMENT')
    expect(csvTemplate.split('\r\n')[0]).toBe('\uFEFF日期时间,收支,金额,交易对方,商品说明,支付方式,备注,订单号')
  })

  it('requests passwords only on demand and submits them only in the multipart retry', async () => {
    const request = vi.fn()
    for (const detail of ['STATEMENT_PASSWORD_REQUIRED', 'INVALID_STATEMENT_PASSWORD']) {
      request.mockResolvedValueOnce(new Response(JSON.stringify({ detail }), { status: 422 }))
    }
    request.mockResolvedValueOnce(new Response('{"id":"ok"}'))
    vi.stubGlobal('fetch', request)
    const file = new File(['archive'], 'example.eml')
    expect(await reconciliation.upload('token', file).catch(errorKey)).toBe('recon.error.STATEMENT_PASSWORD_REQUIRED')
    expect(await reconciliation.upload('token', file, 'wrong').catch(errorKey)).toBe('recon.error.INVALID_STATEMENT_PASSWORD')
    await reconciliation.upload('token', file, ' secret+1 ')
    const calls = request.mock.calls
    expect(calls.map(([, init]) => init.body.get('password'))).toEqual([null, 'wrong', ' secret+1 '])
    for (const [url, init] of calls) {
      expect(url).toMatch(/\/reconciliation\/uploads$/)
      expect(init.body.get('file').name).toBe('example.eml')
      expect(JSON.stringify(init.headers)).not.toMatch(/secret|wrong/)
    }
  })

  it('preserves unfiltered URLs and encodes inclusive date filters with time zones', async () => {
    const request = vi.fn().mockImplementation(async () => new Response('{}'))
    vi.stubGlobal('fetch', request)
    await reconciliation.list('token')
    await reconciliation.detail('token', 'one')
    await reconciliation.list('token', {
      imported_from: '2031-01-04T18:00+08:00', period_to: undefined, offset: 0,
    })
    await reconciliation.detail('token', 'one', {
      date_field: 'transaction', date_to: '2031-01-28', time_to: '10:20:32', order: 'desc', limit: 10,
    })
    const [[base], [detail], [listQuery], [lineQuery]] = request.mock.calls
    expect(base).toMatch(/\/reconciliation\/statements$/)
    expect(detail).toBe(base + '/one')
    expect(listQuery).toBe(base + '?imported_from=2031-01-04T18%3A00%2B08%3A00&offset=0')
    expect(lineQuery).toBe(detail + '?date_field=transaction&date_to=2031-01-28&time_to=10%3A20%3A32&order=desc&limit=10')
  })

  it('hides optional mailbox controls by default and disables checks in progress', () => {
    function render(mailbox?: Parameters<typeof MailboxLine>[0]['mailbox']) {
      return renderToStaticMarkup(<LocaleProvider dictionaries={dictionaries}>
        <MailboxLine mailbox={mailbox} busy={false} check={() => {}}/>
      </LocaleProvider>)
    }
    expect(render()).toBe('')
    expect(render({ enabled: false })).toBe('')
    const settings = { enabled: true, last_checked_at: null, skipped: 12, added: 5 } as const
    expect(render({ ...settings, state: 'checking' })).toContain('disabled')
    const ok = render({ ...settings, state: 'ok' })
    expect(ok).toContain('12')
    expect(ok).toContain('5')
    expect(ok).not.toContain('recon.mail.')
  })

  it('separates reading a private mailbox status from requesting a check', async () => {
    const request = vi.fn().mockImplementation(async () => new Response('{"enabled":false}'))
    vi.stubGlobal('fetch', request)
    await reconciliation.mailbox('token')
    await reconciliation.checkMailbox('token')
    const [[statusPath, get], [checkPath, post]] = request.mock.calls
    expect(statusPath).toMatch(/\/reconciliation\/mailbox$/)
    expect(get.cache).toBe('no-store')
    expect(get.body).toBeUndefined()
    expect(checkPath).toBe(statusPath + '/check')
    expect(post).toMatchObject({ method: 'POST', body: '{}' })
  })

  it('uploads multipart, searches privately and reuses the preview key on retries', async () => {
    const fetchMock = vi.fn().mockImplementation(async () => new Response('{}'))
    vi.stubGlobal('fetch', fetchMock)
    const file = new File(['test'], 'example.eml')
    await reconciliation.upload('token', file)
    const [upload, init] = fetchMock.mock.calls[0]
    expect(upload).toMatch(/\/reconciliation\/uploads$/)
    expect(init.body.get('file').name).toBe('example.eml')
    expect(init.headers['Content-Type']).toBeUndefined()
    await reconciliation.search('token', '1', 'sensitive', true)
    const [url, req] = fetchMock.mock.calls[1]
    expect(url).toMatch(/\/1\/transactions\/search$/)
    expect(JSON.parse(req.body)).toEqual({ q: 'sensitive', original: true })
    await reconciliation.commit('token', '1', 12, ['one'], 'preview', 'same-key')
    await reconciliation.commit('token', '1', 12, ['one'], 'preview', 'same-key')
    for (const [, call] of fetchMock.mock.calls.slice(2)) {
      expect(call.headers['Idempotency-Key']).toBe('same-key')
      expect(JSON.parse(call.body)).toEqual({ version: 12, line_ids: ['one'], preview_id: 'preview' })
    }
  })
})
