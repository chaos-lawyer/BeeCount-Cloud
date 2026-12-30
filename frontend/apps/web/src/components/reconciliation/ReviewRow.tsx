import { useRef } from 'react'
import {
  ArrowLeftRight, CircleAlert, CircleCheck, Copy, Ellipsis, FilePlus2, Info, Link2,
  PencilLine, ReceiptText, Undo2,
} from 'lucide-react'
import { useT } from '@beecount/ui'
import { TransactionDateButton } from '@beecount/web-features'
import type { StatementDraft, StatementLine } from '@beecount/api-client'

import type { LineDate } from './dateFilter'
import { canCreate, minor, noteOf, restricted } from './reviewModel'
import { SourceLabel } from './Shared'

type RowProps = {
  line: StatementLine
  table: boolean
  dateField?: LineDate
  onAddForDate?: (day: string) => void
  blocked: boolean
  note: (note: string) => void
  flush: () => void
  select: (mode: 'primary' | 'existing' | 'more' | 'result' | 'reference' | 'undo') => void
}

function NoteEditor({ line, note, select, flush, blocked }: RowProps) {
  const input = useRef<HTMLInputElement>(null)
  const before = useRef('')
  const t = useT()
  const value = noteOf(line)
  const changed = value !== line.note
  const restore = (val: string) => {
    note(val)
    input.current?.blur()
  }
  return <div className={'rc-editor ' + (changed ? 'rc-edited' : '')}
    onFocus={e => { if (!e.currentTarget.contains(e.relatedTarget)) before.current = value }}
    onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) flush() }}
    onKeyDown={e => {
      if (e.nativeEvent.isComposing || e.keyCode === 229) return
      if (e.key === 'Escape') { e.preventDefault(); restore(before.current) }
      if (e.key === 'Enter' && e.target === input.current) { e.preventDefault(); input.current.blur() }
    }}>
    <label>
      <small>{t('recon.importNote')}</small>
      <span className="relative block">
        <input className="rc-input" ref={input} type="text" autoComplete="off" spellCheck={false} disabled={blocked}
          value={value} onChange={e => note(e.target.value)} aria-label={t('recon.noteFor', { name: line.description })}
          placeholder={t('recon.placeholder')} title={value || t('recon.blank')}/>
        <PencilLine size={14} className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground"/>
      </span>
    </label>
    <div className="flex flex-wrap items-center gap-x-2 text-[11px]">
      <div className="rc-note-actions" onMouseDown={e => e.preventDefault()}>
        <button onClick={() => { note(''); input.current?.focus() }}>{t('recon.clear')}</button>
        <button onClick={() => restore(line.note)}>{t('recon.restore')}</button>
        <button onClick={() => restore(before.current)}>{t('common.cancel')}</button>
      </div>
      {changed && <span className="rc-edited-label">{t('recon.edited')}</span>}
      {changed && !blocked && !line.draft?.action && !line.duplicate_order && line.candidates.some(tx => !restricted(tx)) &&
        <button className="rc-link ml-auto" onClick={() => select('existing')}>{t('recon.changeNote')}</button>}
    </div>
  </div>
}

function Badge({ line, decision }: { line: StatementLine; decision?: StatementDraft | null }) {
  const t = useT()
  const match = line.match
  if (line.stale) return <span className="rc-tag rc-red"><CircleAlert/>{t('recon.stale')}</span>
  if (decision?.action) return <span className={'rc-tag ' + (line.result ? 'rc-green' : 'rc-amber')}>
    {line.result ? <CircleCheck/> : <PencilLine/>}
    {!line.result && t('recon.staged')}{t('recon.action.' + decision.action)}
  </span>
  const risk = line.duplicate_order ? 'order' : line.candidates.find(restricted)?.reason
  if (risk && match !== 'unbound') return <span className="rc-tag rc-amber"><Copy/>{t('recon.risk.' + risk)}</span>
  const [tone, Icon] = ({
    unbound: ['rc-amber', CircleAlert], exact: ['rc-green', Link2], different: ['rc-red', CircleAlert],
    multiple: ['rc-amber', Copy], missing: ['rc-blue', FilePlus2], special: ['rc-amber', Info],
    reference: ['rc-gray', Info],
  } as const)[match]
  const key = match === 'special' ? 'kind.' + line.kind :
    match === 'different' ? 'reason.' + line.candidates[0]?.reason : 'match.' + match
  return <span className={'rc-tag ' + tone}><Icon/>{t('recon.' + key)}</span>
}

export function ReviewRow(props: RowProps) {
  const { line, blocked, select, dateField = 'date', table } = props
  const day = line[dateField] || line.posted
  const altField = dateField === 'date' ? 'posted' : 'date'
  const otherDay = line[altField]
  const t = useT()
  const draft = line.draft?.action ? line.draft : null
  const onAddForDate = !blocked && !draft && line.match !== 'unbound' && canCreate(line)
    ? props.onAddForDate : undefined
  const decision = line.result ?? draft
  const reference = !line.included
  const credit = line.amount_minor < 0
  const Icon = reference ? Info : line.kind === 'repayment' ? ArrowLeftRight : line.kind === 'refund' ? Undo2 : ReceiptText
  const candidate = line.result ? line.current_tx : line.candidates.find(tx => tx.id === draft?.tx_id) ?? line.candidates[0]
  const multi = line.candidates.length > 1 && !draft?.tx_id
  const primary = line.result ? 'result' : reference ? 'reference' : draft ? 'undo' : 'primary'
  const risk = line.duplicate_order || line.candidates.some(restricted)
  const key = primary === 'primary' ? (line.match !== 'unbound' && risk ? 'special' : line.match) : primary
  const summary = line.result ? t('recon.action.' + line.result.action) :
    multi ? t('recon.candidates', { n: line.candidates.length }) :
      candidate ? (candidate.note || candidate.category_name || t('recon.kind.' + candidate.type))
        : t(reference ? 'recon.refTitle' : line.match === 'unbound' ? 'recon.binding' : 'recon.noCandidates')
  const secondary = candidate ? [
    candidate.date.slice(5), candidate.time, candidate.from_account_name, candidate.account_name, candidate.category_name,
  ].filter(Boolean).join(' · ') : t(reference ? (table ? 'recon.table.referenceKind' : 'recon.referenceShort') :
      line.result ? 'recon.receipt' : line.match === 'unbound' ? 'recon.needBind' : 'recon.window')
  return <article className={'rc-row rc-grid ' + (draft ? 'rc-selected' : '')}>
    <div className="rc-day">
      <small>{t('recon.dates.' + dateField)}</small>
      <time dateTime={day}>
        <TransactionDateButton day={day} onAddForDate={onAddForDate}>{day}</TransactionDateButton>
      </time>
      {line.time && dateField === 'date' && <span><time dateTime={line.time}>{line.time}</time></span>}
      {!line.date && dateField === 'date' ? <span>{t('recon.dates.fallback')}</span> :
        otherDay && (otherDay !== day || (line.time && altField === 'date')) && <span>{t('recon.dates.' + altField)} <time dateTime={otherDay}>
          <TransactionDateButton day={otherDay} onAddForDate={onAddForDate}>
            {otherDay.slice(0, 4) === day.slice(0, 4) ? otherDay.slice(5) : otherDay}
          </TransactionDateButton>
        </time>{altField === 'date' && line.time && ' ' + line.time}</span>}
    </div>
    <div className="rc-line rc-bank-line">
      <span className={'rc-kind ' + (reference ? 'rc-gray' : credit ? 'rc-green' : 'rc-amber')}><Icon size={17}/></span>
      <div className="min-w-0 flex-1"><small>{t(table ? 'recon.table.entry' : 'recon.bank')}</small><strong>{line.description}</strong>
        <p><SourceLabel line={line} table={table}/></p>
      </div>
      <strong className={'rc-money ' + (reference || line.kind === 'repayment' ? '' : credit ? 'rc-income' : 'rc-expense')}>
        {minor(-line.amount_minor, 'CNY', true)}
      </strong>
    </div>
    {reference ? <div className="rc-ref-note">—</div> : line.result ?
      <div className="rc-diff"><small>{t('recon.reviewNote')}</small>{noteOf(line) || t('recon.blank')}</div> :
      <NoteEditor {...props}/>}
    <div className="rc-line rc-ledger-line">
      <div><small>{t(line.result ? 'recon.receipt' : 'recon.record')}</small>
        <strong>{summary}</strong><p>{multi ? t('recon.compare') : secondary}</p>
      </div>
      {candidate && !multi && <strong className="rc-money">
        {minor(candidate.amount_minor * (candidate.type === 'expense' ? -1 : 1), 'CNY', true)}
      </strong>}
    </div>
    <div className="rc-badge"><Badge line={line} decision={decision}/></div>
    <div className="rc-actions">
      <button className={'rc-btn ' + (primary === 'primary' && key !== 'exact' ? 'rc-soft' : '')}
        disabled={!reference && !line.result && blocked} onClick={() => select(primary)}>
        {t('recon.btn.' + key)}
      </button>
      {!reference && !line.result && <button className="rc-icon" disabled={blocked}
        aria-label={t('recon.more', { name: line.description })} onClick={() => select('more')}><Ellipsis size={16}/></button>}
    </div>
  </article>
}
