import { useEffect, useState, type ReactNode } from 'react'
import { Search } from 'lucide-react'
import { useT } from '@beecount/ui'
import {
  reconciliation, type StatementDetail, type StatementDraft, type StatementLine, type StatementTx,
  type ReconciliationField,
} from '@beecount/api-client'
import { useAuth } from '../../context/AuthContext'

import { bindingKey, canCreate, candidateAccess, errorKey, linkDraft, minor, noteOf, onlyNote, restricted, sameStatementDay } from './reviewModel'
import { Hint, LineInfo, Modal, NoteDiff, TxInfo } from './Shared'
import type { ModalProps } from './Dialogs'

type Props = ModalProps & {
  data: StatementDetail; line: StatementLine; submit: (draft: StatementDraft) => void
}
type Choice = 'existing' | 'create' | 'ignore'

function Check({ children, checked, change, disabled }: {
  children: ReactNode; checked: boolean; change: (v: boolean) => void; disabled?: boolean
}) {
  return <label className="rc-check"><input type="checkbox" disabled={disabled} checked={checked}
    onChange={e => change(e.target.checked)}/><span>{children}</span></label>
}

function SearchTransactions({ data, line, original, select, selected }: {
  data: StatementDetail; line: StatementLine; original: boolean; selected?: StatementTx; select: (tx?: StatementTx) => void
}) {
  const t = useT()
  const { token } = useAuth()
  const [text, setText] = useState('')
  const [query, search] = useState<string | null>(original ? '' : null)
  const [results, setResults] = useState<StatementTx[]>([])
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    if (query === null) return
    let active = true
    setLoading(true)
    setError('')
    reconciliation.search(token, data.id, query, original)
      .then(rows => { if (active) setResults(rows) })
      .catch(err => { if (active) setError(errorKey(err)) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [data.id, original, query, token])

  const kind = line.kind === 'repayment' ? 'transfer' : line.amount_minor < 0 ? 'income' : 'expense'
  const items = query === null ? line.candidates : results.filter(tx => original || tx.type === kind)
  return <>
    <form className="flex gap-2" onSubmit={e => { e.preventDefault(); select(); search(text.trim()) }}>
      <input className="rc-input flex-1" type="search" autoComplete="off" value={text} maxLength={256}
        aria-label={t('recon.find')} placeholder={t('recon.find')} onChange={e => setText(e.target.value)}/>
      <button className="rc-btn" disabled={loading}><Search size={14}/>{t('recon.search')}</button>
    </form>
    {!original && query !== null && <button className="rc-link" onClick={() => { select(); search(null); setError('') }}>
      {t('recon.suggestions')}
    </button>}
    {loading ? <p role="status">{t('common.loading')}</p> : error ? <Hint warn>{t(error)}</Hint> :
      !items.length ? <p className="text-muted-foreground">{t('recon.noCandidates')}</p> :
      <div className="max-h-56 space-y-2 overflow-y-auto">
        {items.map(tx => {
          const disabled = !original && candidateAccess(data, line, tx) === 'view'
          const reason = original ? 'recon.original' : disabled && tx.reason !== 'claimed' ?
            'recon.unavailable' : 'recon.reason.' + tx.reason
          return <label key={tx.id} className="rc-choice">
            <input type="radio" name="ledgerTx" checked={selected?.id === tx.id} disabled={disabled}
              onChange={() => select(tx)}/>
            <div className="min-w-0 flex-1">
              <TxInfo tx={tx}/>
              <p className={'text-xs ' + (restricted(tx) && !original ? 'rc-warning' : 'text-muted-foreground')}>{t(reason)}</p>
            </div>
          </label>
        })}
      </div>}
  </>
}

export function DecisionDialog({ data, line, submit, initial, initialDate, ...modal }: Props & {
  initial: Choice
  initialDate?: string
}) {
  const t = useT()
  const [choice, choose] = useState<Choice>(line.duplicate_order ? 'ignore' : initial)
  const [tx, chooseTx] = useState<StatementTx | undefined>(() => {
    const candidate = line.candidates[0]
    return line.match !== 'multiple' && line.candidates.length === 1 && sameStatementDay(line, candidate) && !restricted(candidate) &&
      candidateAccess(data, line, candidate) !== 'view' ? candidate : undefined
  })
  const [original, chooseOriginal] = useState<StatementTx>()
  const [fields, setFields] = useState<ReconciliationField[]>([])
  const [writeNote, setWriteNote] = useState(false)
  const [date, setDate] = useState(initialDate || line.date || line.posted)
  const [category, setCategory] = useState('')
  const [account, setAccount] = useState('')
  const [note, setNote] = useState(noteOf(line))
  const [distinct, setDistinct] = useState(false)
  const [keep, setKeep] = useState(false)
  const [why, setWhy] = useState('')
  const cardId = data.bindings[bindingKey(line)]
  const card = data.accounts.find(a => a.id === cardId)?.name
  const create = choice === 'create'
  const refund = line.kind === 'refund'
  const repayment = line.kind === 'repayment'
  const income = line.kind === 'income'
  const mismatch = !!tx && tx.amount_minor !== Math.abs(line.amount_minor)
  const wrongAccount = !!tx && tx.account_id !== cardId
  const access = tx ? candidateAccess(data, line, tx) : 'view'
  const editable = access === 'edit'
  const canUpdate = editable || access === 'note'
  const changed = fields.length > 0 || writeNote
  const needCategory = create ? !refund && !repayment : choice === 'existing' && fields.includes('category')
  const needDate = create || (choice === 'existing' && fields.includes('date'))
  const choices: Choice[] = line.duplicate_order ? ['ignore'] :
    canCreate(line) ? ['existing', 'create', 'ignore'] : ['existing', 'ignore']
  const valid = choice === 'ignore' ? !!why.trim() : (
    (!needCategory || !!category) && (!needDate || !!date) &&
    (create ? canCreate(line) && (!repayment || !!account) && (!refund || !!original) && (!line.candidates.length || distinct) :
      !!tx && access !== 'view' && (!changed || canUpdate) && (!wrongAccount || fields.includes('account')) &&
        (!mismatch || fields.includes('amount') || keep))
  )

  function submitChoice() {
    if (!valid) return
    if (choice === 'ignore') return submit({ ...onlyNote(line), action: 'ignore', reason: why.trim() })
    const dates = needDate ? { date } : {}
    const categories = needCategory ? { category_id: category } : {}
    if (create) {
      return submit({
        action: 'create', ...dates, ...categories, draft_note: note.trim() === line.note ? null : note.trim(),
        ...(repayment && { from_account_id: account }), ...(refund && { original_id: original?.id }),
        ...(distinct && { reason: 'distinct' }),
      })
    }
    if (!tx) return
    const link = linkDraft(line, tx)
    if (mismatch && !fields.includes('amount')) link.reason = 'keep_difference'
    submit(changed ? { ...link, ...dates, ...categories, action: 'update', fields, write_note: writeNote } : link)
  }

  const correction = (field: ReconciliationField, children: ReactNode) =>
    <Check checked={fields.includes(field)} change={on => {
      setFields(on ? [...fields, field] : fields.filter(f => f !== field))
      if (field === 'amount') setKeep(false)
    }}>{children}</Check>

  return <Modal title={t('recon.decide')} {...modal} footer={
    <button className="rc-btn rc-primary" disabled={!valid || modal.busy} onClick={submitChoice}>
      {t('recon.stage.' + (choice === 'existing' ? changed ? 'update' : 'link' : choice))}
    </button>}>
    <LineInfo line={line} table={data.format === 'table'}/>
    <p className="text-xs text-muted-foreground">{card}</p>
    {line.duplicate_order ? <>
      <Hint warn>{t('recon.duplicateOrder')}</Hint>
      {line.candidates.map(item => <TxInfo tx={item} key={item.id}/>)}
    </> : <div className="rc-tabs">
      {choices.map(key => <button key={key} className="rc-btn" aria-pressed={choice === key}
        onClick={() => { choose(key); setWriteNote(false); setFields([]); setKeep(false) }}>
        {t('recon.choice.' + key)}
      </button>)}
    </div>}
    {choice === 'existing' && <>
      <SearchTransactions {...{ data, line }} selected={tx} original={false} select={next => {
        chooseTx(next); setWriteNote(false); setFields([]); setKeep(false); setCategory('')
      }}/>
      {tx && <>
        {editable && <>
          {mismatch && correction('amount', t(income ? 'recon.table.fixAmount' : 'recon.fixAmount', {
            before: minor(tx.amount_minor), after: minor(Math.abs(line.amount_minor)),
          }))}
          {wrongAccount && correction('account', t('recon.fixAccount', { name: card || '' }))}
          {correction('date', t('recon.fixDate', { date: tx.date }))}
          {correction('category', t(income ? 'recon.table.fixCategory' : 'recon.fixCategory'))}
        </>}
        {canUpdate && <div className="rounded-lg border bg-muted/40 p-3">
          <Check checked={writeNote} change={setWriteNote}
            disabled={(tx.note || '') === noteOf(line).trim()}>{t('recon.writeNote')}</Check>
          <NoteDiff before={tx.note} after={noteOf(line).trim()}/>
        </div>}
        {mismatch && !fields.includes('amount') && <Check checked={keep} change={setKeep}>{t('recon.keep')}</Check>}
        {!changed && <Hint>{t('recon.linkHint')}</Hint>}
      </>}
    </>}
    {create && <>
      {line.candidates.some(restricted) && <Hint warn>{t('recon.duplicateRisk')}</Hint>}
      {line.candidates.length > 0 && <Check checked={distinct} change={setDistinct}>{t('recon.distinct')}</Check>}
      {repayment && <label className="rc-field">{t('recon.payFrom')}
        <select value={account} onChange={e => setAccount(e.target.value)}>
          <option value="">{t('recon.select')}</option>
          {data.accounts.filter(a => a.id !== cardId).map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
        </select>
      </label>}
      {refund && <>
        <Hint>{t('recon.originalHint')}</Hint>
        <SearchTransactions data={data} line={line} selected={original} original select={chooseOriginal}/>
      </>}
    </>}
    {needDate && <label className="rc-field">{t('recon.date')}
      <input type="date" value={date} onChange={e => setDate(e.target.value)}/>
    </label>}
    {needCategory && <label className="rc-field">{t(income ? 'recon.table.category' : 'recon.category')}
      <select value={category} onChange={e => setCategory(e.target.value)}>
        <option value="">{t('recon.select')}</option>
        {data.categories.filter(c => c.kind === (income ? 'income' : 'expense'))
          .map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>
    </label>}
    {create && <label className="rc-field">{t('recon.note')}
      <input autoComplete="off" value={note} onChange={e => setNote(e.target.value)}/>
    </label>}
    {choice === 'ignore' && <>
      <label className="rc-field">{t('recon.ignoreReason')}
        <input autoComplete="off" maxLength={512} value={why} onChange={e => setWhy(e.target.value)} placeholder={t('recon.ignoreExample')}/>
      </label>
      <Hint>{t('recon.ignoreHint')}</Hint>
    </>}
  </Modal>
}
