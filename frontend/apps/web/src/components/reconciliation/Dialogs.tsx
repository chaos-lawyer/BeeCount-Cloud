import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useT } from '@beecount/ui'
import type { StatementDetail, StatementLine, StatementPreview, StatementDrafts } from '@beecount/api-client'

import { Bank, Hint, LineInfo, Modal, NoteDiff, TxInfo } from './Shared'
import { bindingOptions, linkDraft, minor, noteOf } from './reviewModel'

export type ModalProps = { close: () => void; busy: boolean; error?: string }

export function BindDialog({ data, submit, ...modal }: ModalProps & {
  data: StatementDetail; submit: (ledger: string, bindings: Record<string, string>) => void
}) {
  const t = useT()
  const [ledger, setLedger] = useState(data.ledger_id || (data.ledgers.length === 1 ? data.ledgers[0].id : ''))
  const [mapping, setMapping] = useState(data.bindings)
  const { keys, accounts } = bindingOptions(data)
  const table = data.format === 'table'
  const locked = data.processed > 0 || !data.verified || data.status === 'conflict'
  const ready = data.ledgers.some(l => l.id === ledger) && keys.length > 0 &&
    keys.every(key => accounts.some(a => a.id === mapping[key]))
  return <Modal title={t(table ? 'recon.table.bindNow' : 'recon.binding')} {...modal} footer={!locked &&
    <button className="rc-btn rc-primary" disabled={!ready || modal.busy}
      onClick={() => submit(ledger, Object.fromEntries(keys.map(key => [key, mapping[key]])))}>
      {t('recon.bind')}
    </button>}>
    <Bank data={data}/>
    <label className="rc-field">{t('recon.target')}
      <select value={ledger} onChange={e => setLedger(e.target.value)} disabled={locked}>
        <option value="">{t('recon.select')}</option>
        {data.ledgers.map(l => <option value={l.id} key={l.id}>{l.name}</option>)}
      </select>
    </label>
    {!data.ledgers.length && <Link className="rc-link" to="/app/ledgers">{t('recon.needLedger')}</Link>}
    {keys.map(key => <label className="rc-field" key={key}>{t(table ? 'recon.table.method' : 'recon.card', { n: key })}
      <select value={Object.prototype.hasOwnProperty.call(mapping, key) ? mapping[key] : ''} disabled={locked}
        onChange={e => setMapping({ ...mapping, [key]: e.target.value })}>
        <option value="">{t('recon.select')}</option>
        {accounts.map(a => <option value={a.id} key={a.id}>
          {[a.name, a.bank_name, a.card_last_four && '•• ' + a.card_last_four].filter(Boolean).join(' · ')}
        </option>)}
      </select>
    </label>)}
    {!accounts.length && <Link className="rc-link" to="/app/accounts">{t(table ? 'recon.table.needAccount' : 'recon.needCard')}</Link>}
    <Hint>{t(locked ? 'recon.locked' : table ? 'recon.table.bindHint' : 'recon.bindHint')}</Hint>
  </Modal>
}

export function BulkDialog({ lines, table, submit, ...modal }: ModalProps & {
  lines: StatementLine[]; table: boolean; submit: (changes: StatementDrafts) => void
}) {
  const t = useT()
  const [selected, setSelected] = useState<string[]>([])
  return <Modal title={t('recon.bulk')} {...modal} footer={
    <button className="rc-btn rc-primary" disabled={!selected.length || modal.busy} onClick={() => {
      submit(Object.fromEntries(lines.filter(l => selected.includes(l.id))
        .map(l => [l.id, linkDraft(l, l.candidates[0])])))
    }}>{t('recon.batchCount', { n: selected.length })}</button>}>
    <Hint>{t('recon.linkHint')}</Hint>
    <label className="rc-check"><input type="checkbox" checked={selected.length === lines.length}
      onChange={e => setSelected(e.target.checked ? lines.map(l => l.id) : [])}/>
      {t('recon.selectAll')}</label>
    {lines.map(line => <label key={line.id} className="rc-choice">
      <input type="checkbox" checked={selected.includes(line.id)}
        onChange={e => setSelected(e.target.checked ? [...selected, line.id] : selected.filter(id => id !== line.id))}/>
      <div className="min-w-0 flex-1"><LineInfo line={line} table={table}/><TxInfo tx={line.candidates[0]}/></div>
    </label>)}
  </Modal>
}

export function PreviewDialog({ data, preview, submit, ...modal }: ModalProps & {
  data: StatementDetail; preview: StatementPreview; submit: () => void
}) {
  const t = useT()
  const lines = new Map(data.lines.map(l => [l.id, l]))
  const changesNotes = preview.items.some(i => i.action === 'update' && lines.get(i.line_id)?.draft?.write_note)
  const [confirmed, setConfirmed] = useState(false)
  return <Modal title={t('recon.previewTitle', { n: preview.items.length })} {...modal} footer={<>
    {changesNotes && <label className="rc-check order-first mr-auto text-xs">
      <input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)}/>
      {t('recon.confirmNotes')}
    </label>}
    <button className="rc-btn rc-primary" disabled={modal.busy || (changesNotes && !confirmed)} onClick={submit}>
      {t('recon.commit')}
    </button></>}>
    <div className="rounded-lg bg-muted/60 p-3">
      <strong>{t('recon.impacts')} · {data.ledgers.find(l => l.id === data.ledger_id)?.name}</strong>
      {Object.entries(preview.impacts).map(([id, amount]) => <div className="rc-line" key={id}>
        <span>{data.accounts.find(a => a.id === id)?.name || id}</span>
        <strong>{minor(amount, data.currency, true)}</strong>
      </div>)}
      {!Object.keys(preview.impacts).length && <p>{t('recon.unchanged')}</p>}
    </div>
    {preview.items.map(({ line_id, action, before, after }) => {
      const line = lines.get(line_id)!
      return <div key={line.id} className="space-y-1 border-b pb-3">
        <span className="rc-tag rc-amber">{t('recon.action.' + action)}</span>
        <LineInfo line={line} table={data.format === 'table'}/>
        {action === 'link' && line.candidates.some(tx => tx.id === before?.id && tx.reason === 'reconciled') &&
          <Hint>{t('recon.reason.reconciled')}</Hint>}
        {before && <div className="text-muted-foreground">{t('recon.before')}<TxInfo tx={before}/></div>}
        {after && (action === 'update' || action === 'create') &&
          <div>{t('recon.after')}<TxInfo tx={after}/></div>}
        {(action === 'create' || line.draft?.write_note) &&
          <div>{t('recon.note')} <NoteDiff before={before?.note} after={after?.note ?? null}/></div>}
        {action !== 'create' && !line.draft?.write_note && noteOf(line) !== line.note &&
          <div className="text-muted-foreground">{t('recon.privateNote')} <NoteDiff after={noteOf(line)}/></div>}
        {line.draft?.reason && <p>{action === 'ignore' ? line.draft.reason :
          t(action === 'create' ? 'recon.distinct' : 'recon.keep')}</p>}
      </div>
    })}
  </Modal>
}

export function ResultDialog({ line, table, reopen, ...modal }: ModalProps & {
  line: StatementLine; table: boolean; reopen: () => void
}) {
  const t = useT()
  const [confirm, ask] = useState(false)
  return <Modal title={t('recon.receipt')} {...modal}
    footer={<button className="rc-btn" disabled={modal.busy} onClick={() => confirm ? reopen() : ask(true)}>
      {t(confirm ? 'recon.confirmReopen' : 'recon.reopen')}
    </button>}>
    <LineInfo line={line} table={table}/>
    <div className="rc-tag rc-green">{t('recon.action.' + line.result?.action)}</div>
    {line.result?.reason && <div>{line.result.action === 'ignore' ? line.result.reason :
      t(line.result.action === 'create' ? 'recon.distinct' : 'recon.keep')}</div>}
    {line.stale && <Hint warn>{t('recon.staleHint')}</Hint>}
    {line.current_tx && <div>{t('recon.current')}<TxInfo tx={line.current_tx}/></div>}
    <div>{t('recon.reviewNote')} <NoteDiff after={noteOf(line)}/></div>
    {confirm && <Hint warn>{t('recon.reopenHint')}</Hint>}
  </Modal>
}

export function SummaryDialog({ data, ...modal }: ModalProps & { data: StatementDetail }) {
  const t = useT()
  const table = data.format === 'table'
  const values = table ? {
    'table.income': data.income_minor,
    'table.expense': data.expense_minor,
    'table.net': data.income_minor == null || data.expense_minor == null ? null : data.income_minor - data.expense_minor,
  } : {
    opening: data.opening_minor,
    debit: data.lines.reduce((n, l) => n + (l.included ? Math.max(0, l.amount_minor) : 0), 0),
    credit: data.lines.reduce((n, l) => n + (l.included ? Math.min(0, l.amount_minor) : 0), 0),
    computed: data.computed_minor,
    closing: data.closing_minor,
    difference: data.computed_minor == null || data.closing_minor == null ? null : data.computed_minor - data.closing_minor,
  }
  return <Modal title={t(table ? 'recon.table.math' : 'recon.math')} {...modal}>
    <Bank data={data}/>
    {Object.entries(values).map(([key, value]) => <div className="rc-line border-b pb-2" key={key}>
      <span>{t('recon.' + key)}</span><strong>{value == null ? '—' : minor(value, data.currency)}</strong>
    </div>)}
    <Hint warn={!data.verified}>{t((table ? 'recon.table.' : 'recon.') + (data.verified ? 'verifiedHint' : 'unverified'))}</Hint>
  </Modal>
}
