import { type ReactNode, useEffect, useRef, useState } from 'react'
import { ChevronRight, LoaderCircle, RefreshCw, ShieldCheck, Upload } from 'lucide-react'
import { useSearchParams } from 'react-router-dom'
import { ApiError, reconciliation, type StatementDetail, type StatementMailbox, type StatementSummary } from '@beecount/api-client'
import { useT, useToast } from '@beecount/ui'

import { useAuth } from '../../context/AuthContext'
import { Bank, Hint, MailboxLine } from '../../components/reconciliation/Shared'
import { Review } from '../../components/reconciliation/Review'
import { errorKey } from '../../components/reconciliation/reviewModel'
import '../../components/reconciliation/reconciliation.css'

export default function ReconciliationPage() {
  const { sessionUserId } = useAuth()
  const [params, setParams] = useSearchParams()
  const id = params.get('statement') || ''
  return <div className="rc" key={sessionUserId}>
    {id ? <OpenStatement key={id} id={id} back={() => setParams({})}/>
      : <Inbox open={statement => setParams({ statement })}/>}
  </div>
}

function LoadState<T>({ load, children, back }: {
  load: () => Promise<T>; children: (data: T) => ReactNode; back?: () => void
}) {
  const t = useT()
  const [result, setResult] = useState<T>()
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  // Each statement has its own keyed instance. Refreshing auth must not
  // replace a review that has unsaved decisions.
  useEffect(() => {
    let active = true
    load().then(data => { if (active) setResult(data) })
      .catch(err => { if (active) setError(errorKey(err)) })
    return () => { active = false }
  }, [attempt])
  if (error) return <Hint warn>{t(error)} <button className="rc-link"
    onClick={() => { setError(''); setAttempt(attempt + 1) }}>{t('recon.retry')}</button>
    {back && <button className="rc-link ml-3" onClick={back}>{t('recon.inbox')}</button>}</Hint>
  return result ? children(result) : <p role="status" className="my-4 text-muted-foreground">{t('common.loading')}</p>
}

function OpenStatement({ id, back }: { id: string; back: () => void }) {
  const { token } = useAuth()
  return <LoadState<StatementDetail> load={() => reconciliation.detail(token, id)} back={back}>
    {initial => <Review initial={initial} back={back}/>}
  </LoadState>
}

function Inbox({ open }: { open: (id: string) => void }) {
  const { token } = useAuth()
  const t = useT()
  const toast = useToast()
  const fileRef = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [dragging, drag] = useState(false)
  const [reload, refresh] = useState(0)
  const [mailbox, setMailbox] = useState<StatementMailbox>()
  const [checking, setChecking] = useState(false)
  const active = useRef(true)
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])

  // Old servers and non-owners keep the manual upload flow. Poll only while
  // the server reports a running check, never initiate a check on page load.
  useEffect(() => {
    if (checking) return
    let current = true
    let timer: number | undefined
    async function read(poll = false) {
      try {
        const next = await reconciliation.mailbox(token)
        if (!current) return
        setMailbox(next)
        if (!next.enabled) return
        if (next.state === 'checking') timer = window.setTimeout(() => { void read(true) }, 3000)
        else if (poll && next.state === 'ok') refresh(n => n + 1)
      } catch {
        if (current) setMailbox(undefined)
      }
    }
    void read()
    return () => { current = false; window.clearTimeout(timer) }
  }, [token, reload, checking])

  async function checkMailbox() {
    if (!mailbox?.enabled || checking || mailbox.state === 'checking') return
    setChecking(true)
    try {
      const next = await reconciliation.checkMailbox(token)
      if (!active.current) return
      setMailbox(next)
      if (next.enabled && next.state === 'ok') refresh(n => n + 1)
    } catch (err) {
      if (active.current) toast.error(t(err instanceof ApiError && err.status === 429
        ? 'recon.mail.cooldown' : 'recon.mail.error'))
    } finally {
      if (active.current) setChecking(false)
    }
  }

  async function upload(file?: File) {
    if (busy || !file) return
    if (!/\.eml$/i.test(file.name) || file.size === 0) return setError('recon.error.INVALID_STATEMENT')
    if (file.size > 5 * 1024 * 1024) return setError('recon.error.size')
    setError('')
    setBusy(true)
    try {
      const result = await reconciliation.upload(token, file)
      if (!active.current) return
      if (result.duplicate) toast.info(t('recon.duplicate'))
      open(result.id)
    } catch (err) {
      setError(errorKey(err))
    } finally {
      setBusy(false)
    }
  }

  return <div className="mx-auto max-w-4xl space-y-4">
    <div className="rc-title"><h1>{t('nav.reconciliation')}</h1></div>
    <section className="card p-4 md:p-6">
      <input hidden ref={fileRef} type="file" accept=".eml,message/rfc822" disabled={busy}
        onChange={event => { void upload(event.target.files?.[0]); event.target.value = '' }}/>
      <button type="button" disabled={busy} onClick={() => fileRef.current?.click()}
        onDragOver={e => { e.preventDefault(); drag(true) }} onDragLeave={() => drag(false)}
        onDrop={e => {
          e.preventDefault()
          drag(false)
          if (e.dataTransfer.files.length !== 1) return setError('recon.error.INVALID_STATEMENT')
          void upload(e.dataTransfer.files[0])
        }}
        className={'rc-drop ' + (dragging ? 'rc-active' : '')}>
        {busy ? <LoaderCircle size={28} className="animate-spin"/> : <Upload size={28}/>}
        <strong className="text-base">{t(busy ? 'recon.parsing' : 'recon.upload')}</strong>
        <span className="text-muted-foreground">{t('recon.formats')}</span>
      </button>
      <div className="mt-4 flex items-start gap-2 text-xs text-muted-foreground">
        <ShieldCheck size={16}/>{t('recon.privacy')}
      </div>
      {error && <div className="mt-3"><Hint warn>{t(error)}</Hint></div>}
    </section>
    <section className="card p-4 md:p-6">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="text-base font-semibold">{t('recon.inbox')}</h2>
        <button className="rc-link" onClick={() => refresh(n => n + 1)}><RefreshCw size={14}/>{t('recon.reload')}</button>
      </div>
      <MailboxLine mailbox={mailbox} busy={checking} check={checkMailbox}/>
      <LoadState<StatementSummary[]> key={reload} load={() => reconciliation.list(token)}>
        {items => items.length ? items.map(item => <button key={item.id} onClick={() => open(item.id)}
          className="flex w-full flex-wrap items-center justify-between gap-4 border-t py-4 hover:bg-muted/30">
          <Bank data={item}/>
          <div className="flex items-center gap-3">
            {mailbox?.enabled && item.source === 'imap' && <span className="rc-tag rc-blue">{t('recon.mail.title')}</span>}
            <span>{item.processed} / {item.total}</span>
            <span className={'rc-tag ' + (!item.verified || item.status === 'conflict' ? 'rc-red' :
              item.status === 'complete' ? 'rc-green' : 'rc-amber')}>{t('recon.status.' + item.status)}</span>
            <ChevronRight size={16}/>
          </div>
        </button>) : <p className="py-5 text-center text-muted-foreground">{t('recon.emptyInbox')}</p>}
      </LoadState>
    </section>
  </div>
}
