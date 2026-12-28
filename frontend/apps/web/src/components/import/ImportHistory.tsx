import { useState } from 'react'
import {
  fetchImportBatch, fetchImportHistory, undoImportBatch,
  type ImportHistoryDetail, type ImportHistoryItem,
} from '@beecount/api-client'
import { Button, useT } from '@beecount/ui'
import { ConfirmDialog } from '@beecount/web-features'

export function ImportHistory({ token, ledgerId, name }: { token: string; ledgerId: string; name: string }) {
  const t = useT()
  const [items, setItems] = useState<ImportHistoryItem[]>()
  const [more, setMore] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [detail, setDetail] = useState<ImportHistoryDetail>()
  const [confirm, setConfirm] = useState(false)

  async function run(load: () => Promise<void>) {
    setBusy(true)
    setFailed(false)
    try {
      await load()
    } catch {
      setFailed(true)
      setDetail(undefined)
    } finally {
      setConfirm(false)
      setBusy(false)
    }
  }
  function batches(before?: number) {
    void run(async () => {
      const page = await fetchImportHistory(token, ledgerId, before)
      setItems(before && items ? [...items, ...page.items] : page.items)
      setMore(page.more)
      if (!before) setDetail(undefined)
    })
  }
  return (
    <section className="space-y-3 rounded-lg border border-border bg-card p-4 text-sm">
      <Button variant="outline" size="sm" disabled={busy} onClick={() => batches()}>
        {t('import.history.title', { name })}
      </Button>
      {failed && <p role="alert" className="text-destructive">{t('import.history.failed')}</p>}
      {items?.length === 0 && <p>{t('import.history.empty')}</p>}
      {!!items?.length && (
        <div className="grid gap-4 lg:grid-cols-[auto_minmax(0,1fr)]">
          <div className="max-h-96 space-y-1 overflow-y-auto">
            {items.map(batch => (
              <button type="button" disabled={busy} key={batch.batch_id}
                className="block w-full rounded-md px-3 py-2 text-left hover:bg-muted aria-pressed:bg-muted"
                aria-pressed={batch.batch_id === detail?.batch_id}
                onClick={() => void run(async () => setDetail(await fetchImportBatch(token, ledgerId, batch.batch_id)))}>
                <div>#{batch.batch_id} · {new Date(batch.created_at).toLocaleString()}</div>
                <div className="text-xs text-muted-foreground">
                  {t('import.progress.completeBody', { created: batch.created, skipped: batch.skipped })}
                </div>
              </button>
            ))}
            {more && <Button size="sm" disabled={busy} variant="ghost"
              onClick={() => batches(items[items.length - 1].batch_id)}>{t('import.history.more')}</Button>}
          </div>
          {detail && (
            <div className="min-w-0 space-y-2">
              <HistoryRows key={detail.batch_id} detail={detail} />
              {detail.eligible > 0 && (
                <Button variant="destructive" size="sm" disabled={busy} onClick={() => setConfirm(true)}>
                  {t('import.history.undo', { count: detail.eligible })}
                </Button>
              )}
              <ConfirmDialog open={confirm} loading={busy}
                title={t('import.history.undo', { count: detail.eligible })}
                description={t('import.history.confirm', { name, id: detail.batch_id, count: detail.eligible })}
                cancelText={t('common.cancel')} confirmText={t('import.history.undo', { count: detail.eligible })}
                onCancel={() => setConfirm(false)}
                onConfirm={() => void run(async () => setDetail(await undoImportBatch(token, ledgerId, detail)))} />
            </div>
          )}
        </div>
      )}
    </section>
  )
}

export function HistoryRows({ detail }: { detail: ImportHistoryDetail }) {
  const t = useT()
  const [limit, setLimit] = useState(100)
  if (!detail.rows.length) return <p>{t('import.history.legacy')}</p>
  return (
    <>
      <p className="font-medium">
        #{detail.batch_id} · {detail.undone ? t('import.history.undone') : t('import.history.review')}
      </p>
      <ul className="max-h-72 divide-y overflow-auto text-xs">
        {detail.rows.slice(0, limit).map(row => (
          <li key={row.source_row_number} className="space-y-1 py-2">
            <span className="font-medium">
              L{row.source_row_number} · {t(`import.history.${row.undo_state}`)}
              {row.action === 'skip' && <> · {t(`import.plan.reason.${row.reason}`)}</>}
            </span>
            {row.amount != null && (
              <p className="break-words tabular-nums">
                {[row.happened_at && new Date(row.happened_at).toLocaleString(), row.account,
                  row.currency + ' ' + row.amount.toFixed(2), row.note].filter(Boolean).join(' · ')}
              </p>
            )}
            <p className="break-all text-muted-foreground">{row.transaction_id}</p>
          </li>
        ))}
        {limit < detail.rows.length && <li><Button size="sm" variant="ghost"
          onClick={() => setLimit(limit + 100)}>{t('import.history.more')}</Button></li>}
      </ul>
    </>
  )
}
