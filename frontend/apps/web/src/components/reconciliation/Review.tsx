import { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft, ArrowRight, ChevronRight, CircleAlert, CircleCheck, Cloud, ListChecks,
  PencilLine, RefreshCw, Search,
} from 'lucide-react'
import { useT, useToast } from '@beecount/ui'
import {
  ApiError, reconciliation, type ClosingPatch, type StatementDetail, type StatementDrafts, type StatementLine, type StatementPreview,
} from '@beecount/api-client'

import { useAuth } from '../../context/AuthContext'
import { Bank, Hint, Modal } from './Shared'
import { Closing, Followups } from './Closing'
import { BindDialog, BulkDialog, PreviewDialog, ResultDialog, SummaryDialog } from './Dialogs'
import { DecisionDialog } from './DecisionDialog'
import { ReviewRow } from './ReviewRow'
import { DateControls, DateHeading, useDates } from './DateControls'
import { selectLines, type LineDate } from './dateFilter'
import {
  bindingKey, bulkEligible, canCreate, candidateAccess, canQuickLink, DraftWriter, errorKey, linkDraft, newRequestKey, onTab,
  minor, onlyNote, reviewDifferences, selectedIds, tabs, withDrafts, type Tab,
} from './reviewModel'

type Panel =
  | { kind: 'bind' | 'summary' | 'reference' | 'ledger' | 'bulk' }
  | { kind: 'result'; line: StatementLine }
  | { kind: 'decision'; line: StatementLine; initial: 'existing' | 'create' | 'ignore'; initialDate?: string }
  | { kind: 'preview'; preview: StatementPreview; ids: string[]; key: string; version: number }

export function Review({ initial, back }: { initial: StatementDetail; back: () => void }) {
  const t = useT()
  const toast = useToast()
  const { token } = useAuth()
  const tokenRef = useRef(token)
  tokenRef.current = token
  const [data, setData] = useState(initial)
  const [panel, show] = useState<Panel | null>(null)
  const [tab, switchTab] = useState<Tab>(initial.status === 'complete' ? 'processed' : 'pending')
  const [query, search] = useState('')
  const table = data.format === 'table'
  const dates = useDates<LineDate>(['date', 'posted'], table)
  const [busy, setBusy] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [draftError, setDraftError] = useState('')
  const timer = useRef<number>()
  const [writer] = useState(() => new DraftWriter(initial.version, (version, changes) =>
    reconciliation.drafts(tokenRef.current, initial.id, version, changes)))

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (writer.dirty) { event.preventDefault(); event.returnValue = '' }
    }
    window.addEventListener('beforeunload', warn)
    return () => {
      window.clearTimeout(timer.current)
      window.removeEventListener('beforeunload', warn)
      void writer.flush().catch(() => {})
    }
  }, [writer])

  function flush() {
    window.clearTimeout(timer.current)
    return writer.flush().then(() => setSaving(writer.dirty)).catch(err => {
      setSaving(false)
      setDraftError(errorKey(err))
      show(null)
    })
  }

  function change(changes: StatementDrafts, typing = false, editedNotes?: string[]) {
    setData(prev => withDrafts(prev, changes))
    writer.put(changes, editedNotes ?? (typing ? Object.keys(changes) : []))
    setSaving(true)
    setError('')
    window.clearTimeout(timer.current)
    if (typing) timer.current = window.setTimeout(() => { void flush() }, 500)
    else { show(null); void flush() }
  }

  function close() { show(null); setError('') }

  async function task(work: () => Promise<void>, recover = false) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      if (!recover) {
        window.clearTimeout(timer.current)
        await writer.flush()
        setSaving(false)
      }
      await work()
    } catch (err) {
      const key = errorKey(err)
      if (writer.dirty || (err instanceof ApiError && err.status === 409)) {
        show(null)
        setDraftError(key)
      } else setError(key)
    } finally {
      setBusy(false)
    }
  }

  function replace(next: StatementDetail) {
    writer.version = next.version
    setData(next)
    close()
    setDraftError('')
  }

  function updateClosing(patch: ClosingPatch) {
    if (!data.closing) return
    const stamp = data.closing.stamp
    void task(async () => {
      replace(await reconciliation.closing(tokenRef.current, data.id, writer.version, stamp, patch))
      if (patch.action === 'mark') show({ kind: 'ledger' })
    })
  }

  function reload() {
    void task(async () => {
      const fresh = await reconciliation.detail(tokenRef.current, data.id)
      const changes = writer.recoverNotes(fresh)
      writer.reset(fresh.version)
      replace(fresh)
      if (Object.keys(changes).length) change(changes, false, Object.keys(changes))
    }, !!draftError)
  }

  function preview() {
    void task(async () => {
      const version = writer.version
      const result = await reconciliation.preview(tokenRef.current, data.id, version, ids)
      show({ kind: 'preview', preview: result, version, ids, key: newRequestKey() })
    })
  }

  function commit() {
    if (panel?.kind !== 'preview') return
    void task(async () => {
      const result = await reconciliation.commit(tokenRef.current, data.id, panel.version,
        panel.ids, panel.preview.preview_id, panel.key)
      writer.version = result.version
      toast.success(t('recon.committed', { n: panel.ids.length }))
      close()
      try {
        const fresh = await reconciliation.detail(tokenRef.current, data.id)
        replace(fresh)
        switchTab(fresh.status === 'complete' ? 'processed' : 'pending')
        search('')
      } catch {
        // Commit succeeded. Never present the old preview as a new decision.
        setDraftError('recon.error.reloadCommit')
      }
    })
  }

  function choose(line: StatementLine, action: 'primary' | 'existing' | 'more' | 'result' | 'reference' | 'undo') {
    setError('')
    if (action === 'undo') return change({ [line.id]: onlyNote(line) })
    if (action === 'result') return show({ kind: 'result', line })
    if (action === 'reference') return show({ kind: 'reference' })
    if (line.match === 'unbound') return show({ kind: 'bind' })
    if (line.duplicate_order) return show({ kind: 'decision', line, initial: 'ignore' })
    if (action === 'primary' && canQuickLink(line) && candidateAccess(data, line, line.candidates[0]) !== 'view') {
      return change({ [line.id]: linkDraft(line, line.candidates[0]) })
    }
    const create = action === 'primary' && !line.candidates.length && canCreate(line)
    show({ kind: 'decision', line, initial: create ? 'create' : 'existing' })
  }

  const { lines } = data
  const blocked = !data.verified || data.status === 'conflict' || data.status === 'invalid'
  const unbound = data.status === 'unbound'
  const ledger = data.ledgers.find(l => l.id === data.ledger_id)
  const inRange = selectLines(lines, dates.field, dates.range, dates.order)
  const ids = selectedIds(inRange)
  const outside = dates.active ? selectedIds(lines).length - ids.length : 0
  const filtered = inRange.filter(l => [l.description, bindingKey(l)].join(' ').toLowerCase().includes(query.trim().toLowerCase()))
  const visible = filtered.filter(line => onTab(line, tab))
  const bulk = bulkEligible(lines, visible)
  const modal = { busy, close, error: error && t(error) }
  const progress = data.total ? data.processed / data.total * 100 : 0
  const pending = data.total - data.processed
  const stale = lines.some(line => line.stale)
  const differences = reviewDifferences(lines)

  return <>
    <div className="rc-title">
      <div className="flex items-center gap-2">
        <button className="rc-icon" aria-label={t('recon.inbox')} disabled={busy}
          onClick={() => { void task(async () => back()) }}><ArrowLeft size={16}/></button>
        <h1>{t('nav.reconciliation')}</h1>
      </div>
      <button className="rc-btn" onClick={reload} disabled={busy || !!draftError}>
        <RefreshCw size={14}/>{t('recon.refresh')}
      </button>
    </div>
    <section className="rc-summary card">
      <Bank data={data}/>
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          {ledger && <strong>{ledger.name}</strong>}
          {Object.entries(data.bindings).map(([key, id]) => {
            const account = data.accounts.find(a => a.id === id)?.name
            return <span key={key}>{table ? key + ' → ' + account : account + ' ·· ' + key}</span>
          })}
          <button className={'rc-btn ' + (unbound ? 'rc-primary' : 'rc-soft')} disabled={busy || !!draftError}
            onClick={() => show({ kind: 'bind' })}>{t(unbound ? table ? 'recon.table.bindNow' : 'recon.bindNow' : 'recon.binding')}</button>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className={'flex items-center gap-1 ' + (data.verified ? 'rc-success' : 'text-destructive')}>
            {data.verified ? <CircleCheck size={15}/> : <CircleAlert size={15}/>}
            {t((table ? 'recon.table.' : 'recon.') + (data.verified ? 'verified' : 'unverified'))}
          </span>
          <button className="rc-link" onClick={() => show({ kind: 'summary' })}>
            {t(table ? 'recon.table.math' : 'recon.math')}
          </button>
        </div>
      </div>
      <div>
        <div className="mb-2 flex flex-wrap justify-between gap-2 text-xs">
          <strong>{t('recon.progress', { n: data.processed, total: data.total })}</strong>
          <span className="text-muted-foreground">{t('recon.remaining', { n: pending })}</span>
        </div>
        <div className="h-1.5 overflow-hidden rounded-full bg-border">
          <div className="h-full rounded-full bg-primary" style={{ width: progress + '%' }}/>
        </div>
      </div>
    </section>
    {data.closing && !blocked && <fieldset disabled={busy || !!draftError} className="min-w-0">
      <Closing key={data.closing.stamp} data={data} submit={updateClosing} inspect={() => show({ kind: 'ledger' })}/>
    </fieldset>}
    {blocked && <Hint warn>{t(data.status === 'conflict' ? 'recon.versionConflict' :
      table ? 'recon.table.unverified' : 'recon.unverified')}</Hint>}
    {differences.count > 0 && <Hint>{t(table ? 'recon.table.differences' : 'recon.differences', {
      count: differences.count, amount: minor(table ? -differences.amount : differences.amount, data.currency, true),
    })}</Hint>}
    {stale && <Hint warn>{t('recon.staleHint')} <button className="rc-link"
      onClick={() => switchTab('processed')}>{t('recon.receipt')}</button></Hint>}
    {!panel && error && <Hint warn>{t(error)}</Hint>}
    {draftError && <Hint warn>{t(draftError)} <button className="rc-btn" disabled={busy}
      onClick={reload}>{t(writer.dirty ? 'recon.recover' : 'recon.reload')}</button></Hint>}

    <fieldset className="min-w-0" disabled={busy || !!draftError}>
      <section className="card">
        <div className="rc-toolbar">
          <nav className="rc-tabs">
            {tabs.map(key => <button className="rc-btn" key={key} aria-pressed={tab === key}
              onClick={() => switchTab(key)}>{t('recon.tab.' + key)} {filtered.filter(l => onTab(l, key)).length}</button>)}
          </nav>
          <DateControls dates={dates}/>
          <label className="rc-search relative flex min-w-0 flex-1 items-center gap-1 md:max-w-44">
            <Search size={14} className="absolute left-2 text-muted-foreground"/>
            <input className="rc-input" style={{ paddingLeft: 28 }} type="search" autoComplete="off"
              placeholder={t(table ? 'recon.table.filter' : 'recon.filter')}
              aria-label={t(table ? 'recon.table.filter' : 'recon.filter')} value={query}
              onChange={e => search(e.target.value)}/>
          </label>
          {(tab === 'pending' || tab === 'exact') &&
            <button className="rc-btn" onClick={() => show({ kind: 'bulk' })} disabled={blocked || !bulk.length}>
              <ListChecks size={15}/>{t('recon.bulk')}
            </button>}
        </div>
        {visible.length > 0 ? <>
          <div className="rc-grid rc-head">
            <DateHeading dates={dates} field={dates.field}/>
            <span>{t(table ? 'recon.table.entry' : 'recon.bank')}</span>
            <span className="flex items-center gap-1">{t(tab === 'processed' ? 'recon.reviewNote' : 'recon.importNote')}<PencilLine size={14}/></span>
            <span>{t(tab === 'processed' ? 'recon.receipt' : 'recon.record')}</span>
            <span>{t('recon.state')}</span><span className="text-right">{t('recon.operation')}</span>
          </div>
          {/* 对账日期走原有新增草稿、查重和预览流程，避免直接写入一笔未关联的交易。 */}
          {visible.map(line => <ReviewRow line={line} table={table} dateField={dates.field} key={line.id} blocked={blocked}
            onAddForDate={ledger && !unbound ? initialDate => {
              setError('')
              show({ kind: 'decision', line, initial: 'create', initialDate })
            } : undefined}
            select={mode => choose(line, mode)} flush={() => { void flush() }}
            note={value => change({ [line.id]: { ...line.draft, draft_note: value === line.note ? null : value } }, true)}/>)}
        </> : <div className="space-y-3 border-t p-10 text-center text-muted-foreground">
          {dates.active ? <>
            <p>{t('recon.dates.empty')}</p>
            <button className="rc-btn" onClick={dates.clear}>{t('recon.dates.reset')}</button>
          </> : <>
            <p>{t(pending ? 'recon.empty' : 'recon.finished')}</p>
            <button className="rc-btn" onClick={() => { switchTab(pending ? 'pending' : 'processed'); search('') }}>
              {t(pending ? 'recon.tab.pending' : 'recon.receipt')}
            </button>
          </>}
        </div>}
        <div className="rc-bottom">
          <span className="flex items-center gap-1"><Cloud size={16}/>{t('recon.sync')}</span>
          {!unbound && <button className="rc-link" onClick={() => show({ kind: 'ledger' })}>
            {t('recon.ledgerOnly')} · {data.ledger_only.length}<ChevronRight size={14}/></button>}
        </div>
      </section>
      <footer className="rc-footer card">
        <div>
          <strong>{t(dates.active ? 'recon.dates.inRange' : 'recon.selected', { n: ids.length })}</strong>
          {outside > 0 && <p className="text-xs text-muted-foreground">{t('recon.dates.outside', { n: outside })}</p>}
        </div>
        <span className="mr-auto hidden text-xs text-muted-foreground md:block" role="status">
          {t(saving ? 'recon.saving' : ids.length ? 'recon.saved' : 'recon.start')}
        </span>
        {!!ids.length && <button className="rc-link" onClick={() =>
          change(Object.fromEntries(inRange.filter(l => l.draft?.action).map(l => [l.id, onlyNote(l)])))}>
          {t('recon.reset')}</button>}
        <button className="rc-btn rc-primary" disabled={!ids.length || blocked || unbound} onClick={preview}>
          {t('recon.preview')}<ArrowRight size={15}/>
        </button>
      </footer>
    </fieldset>

    {panel?.kind === 'bind' && <BindDialog data={data} {...modal} submit={(id, bindings) => {
      void task(async () => {
        replace(await reconciliation.bind(tokenRef.current, data.id, writer.version, id, bindings))
        switchTab('pending')
      })
    }}/>}
    {panel?.kind === 'ledger' && <Modal title={t('recon.ledgerOnly')} {...modal}>
      <Hint>{t('recon.onlyHint')}</Hint>
      {data.ledger_only.length ? <fieldset disabled={busy}><Followups data={data} submit={updateClosing}/></fieldset> :
        <p>{t('recon.empty')}</p>}
    </Modal>}
    {panel?.kind === 'summary' && <SummaryDialog data={data} {...modal}/>}
    {panel?.kind === 'reference' && <Modal title={t('recon.refTitle')} {...modal}>
      <Hint>{t(table ? 'recon.table.reference' : 'recon.reference')}</Hint>
    </Modal>}
    {panel?.kind === 'result' && <ResultDialog {...modal} line={panel.line} table={table} reopen={() => {
      if (data.closing?.snapshot) {
        close()
        setError('recon.close.openFirst')
        return
      }
      void task(async () => {
        replace(await reconciliation.reopen(tokenRef.current, data.id, writer.version, [panel.line.id]))
        switchTab('pending')
      })
    }}/>}
    {panel?.kind === 'bulk' && <BulkDialog {...modal} lines={bulk} table={table} submit={changes => change(changes)}/>}
    {panel?.kind === 'decision' && <DecisionDialog data={data} {...modal} line={panel.line}
      initial={panel.initial} initialDate={panel.initialDate} submit={draft => change({ [panel.line.id]: draft }, false,
        draft.action === 'create' && (draft.draft_note ?? null) !== (panel.line.draft?.draft_note ?? null) ? [panel.line.id] : [])}/>}
    {panel?.kind === 'preview' && <PreviewDialog {...modal} data={data} preview={panel.preview} submit={commit}/>}
  </>
}
