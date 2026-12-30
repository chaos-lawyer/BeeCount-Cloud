import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi, afterEach } from 'vitest'
import { LocaleProvider } from '@beecount/ui'
import { previewImport, streamExecuteImport, type ImportSummary } from '@beecount/api-client'
import { ImportReview, canImport } from './components/import/ImportReview'
import { ImportStatsCard } from './components/import/ImportStatsCard'
import { TransactionsPreviewCard } from './components/import/TransactionsPreviewCard'
import { dictionaries } from './i18n'

const sample = {
  source_row_number: 11, action: 'review', reason: 'similar', matched_row: 2, matched_description: 'Dinner',
  tx_type: 'expense', amount: '20', currency_code: 'USD', account_name: 'Cash', tag_names: [],
  happened_at: '2026-12-23T04:00:00Z', note: 'Lunch',
}
const entities = { new_names: [], matched_names: [] }
const summary = {
  sample_transactions: [sample],
  review_transactions: [sample],
  rates: {},
  stats: {
    total_rows: 3, create_count: 1, review_count: 1, skipped_dedup: 1,
    parse_errors_total: 0, parse_warnings_total: 0,
    missing_rates: ['USD'], base_currency: 'CNY', total_signed_amount: null,
    accounts: entities, categories: entities, tags: entities,
    currency_totals: [{ currency: 'USD', expense: '20', income: '0', transfer_count: 0 }],
  },
} as unknown as ImportSummary

afterEach(() => vi.unstubAllGlobals())

describe('file import review', () => {
  it('blocks stale, incomplete or empty previews', () => {
    const ready = { ...summary.stats, review_count: 0, missing_rates: [] }
    expect(canImport(ready)).toBe(true)
    expect(canImport({ ...ready, create_count: 0 })).toBe(false)
    expect(canImport({ ...ready, review_count: 1 })).toBe(false)
    expect(canImport({ ...ready, parse_errors_total: 1 })).toBe(false)
    expect(canImport({ ...ready, missing_rates: ['USD'] })).toBe(false)
  })

  it('shows original currencies, unresolved rows and their matches', () => {
    const html = renderToStaticMarkup(
      <LocaleProvider dictionaries={dictionaries}>
        <ImportStatsCard stats={summary.stats} />
        <ImportReview summary={summary} disabled={false} onApply={async () => undefined} />
        <TransactionsPreviewCard samples={summary.sample_transactions} totalRows={3} />
      </LocaleProvider>,
    )
    expect(html).toContain('L11')
    expect(html).toContain('L2')
    expect(html).toContain('Dinner')
    expect(html).toContain('Lunch')
    expect(html).toContain('20.00 USD')
    expect(html).toContain('1 USD =')
    expect(html).not.toContain('import.plan.')
    expect(html).not.toContain('20.00 CNY')
  })

  it('does not invent a clock time for a date-only row', () => {
    const day = { ...summary.sample_transactions[0], happened_at: '2026-12-23T00:00:00', has_time: false }
    const html = renderToStaticMarkup(
      <LocaleProvider dictionaries={dictionaries}>
        <ImportReview summary={{ ...summary, review_transactions: [day] }} disabled={false} onApply={async () => undefined} />
        <TransactionsPreviewCard samples={[day]} totalRows={1} />
      </LocaleProvider>,
    )
    expect(html).toContain('2026-12-23')
    expect(html).not.toContain(':00:00')
  })

  it('shows the base value for each planned foreign transaction', () => {
    const converted = { ...summary.sample_transactions[0], action: 'create' as const, native_amount: '144' }
    const html = renderToStaticMarkup(
      <LocaleProvider dictionaries={dictionaries}>
        <TransactionsPreviewCard samples={[converted]} baseCurrency="CNY" totalRows={1} />
      </LocaleProvider>,
    )
    expect(html).toContain('20.00 USD')
    expect(html).toContain('≈ 144.00 CNY')
  })

  it('never reports success or a clean rollback after a broken stream', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('event: stage\ndata: {"stage":"transactions"}\n\n')))
    const events = streamExecuteImport('test', 'import', 'confirmed')
    expect((await events.next()).value).toMatchObject({ event: 'stage' })
    await expect(events.next()).rejects.toMatchObject({ code: 'IMPORT_NETWORK' })
  })

  it('sends explicit decisions, base conversion and confirmed preview ID', async () => {
    const request = vi.fn().mockResolvedValueOnce(Response.json(summary)).mockResolvedValueOnce(
      new Response('event: complete\ndata: {"batch_id":12,"created_tx_count":1,"rows":[]}\n\n'),
    )
    vi.stubGlobal('fetch', request)
    const changes = { decisions: { 11: 'create' as const }, rates: { USD: '7.15' } }
    await previewImport('test', 'import', changes)
    expect(JSON.parse(request.mock.calls[0][1].body)).toEqual(changes)
    const events = []
    for await (const event of streamExecuteImport('test', 'import', 'confirmed')) events.push(event)
    expect(request.mock.calls[1][0]).toContain('/execute?preview_id=confirmed')
    expect(events[0]).toMatchObject({ event: 'complete', data: { batch_id: 12 } })
  })
})
