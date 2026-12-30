import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { Check, Copy, Download, Merge, Split } from 'lucide-react'
import { Button, Input, useT } from '@beecount/ui'
import { Amount } from '@beecount/web-features'
import type { ReadTransaction } from '@beecount/api-client'
import { useAuth } from '../../context/AuthContext'
import {
  ChangedClaims, claimDate, claimsMatch, editedGroup, loadClaims, mergeClaims, sheetClipboard, splitClaim, validateSheet,
  type ClaimLine, type ClaimView,
} from '../../lib/reimbursementSheet'
import { decimal, reimbursementXlsx } from '../../lib/reimbursementXlsx'

type Props = {
  book: string
  base: string
  currency: string
  view: ClaimView
  rows: ReadTransaction[]
  lines: ClaimLine[]
  masked: boolean
  onChange: (lines: ClaimLine[]) => void
  onBack: () => void
  onExported: () => void
  onStale: () => void
}

const grid = 'md:grid md:grid-cols-[20px_146px_98px_1fr_1.6fr_0.8fr] md:items-center md:gap-2'
const checkbox = 'size-4 shrink-0 cursor-pointer accent-primary'

export function ReimbursementSheet({ book, base, currency, view, rows, lines, masked, onChange, onBack, onExported, onStale }: Props) {
  const t = useT()
  const { token } = useAuth()
  const projectId = useId()
  const [picked, setPicked] = useState(new Set<string>())
  const [project, setProject] = useState('')
  const [completed, setCompleted] = useState<'copy' | 'file'>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const request = useRef<AbortController>()
  useEffect(() => () => request.current?.abort(), [masked, token])
  const originals = useMemo(() => new Map(rows.map(row => [row.id, row])), [rows])
  const valid = validateSheet(lines, rows, view, base)
  const projects = [...new Set(lines.map(line => line.project.trim()).filter(Boolean))]
  const amountText = (minor: number) => masked ? '••••••'
    : Number.isSafeInteger(minor) && minor > 0 ? decimal(minor) : '—'
  const total = lines.reduce((sum, line) => sum + line.amountMinor, 0)

  function update(next: ClaimLine[]) {
    setCompleted(undefined)
    setError('')
    onChange(next)
  }

  async function output(kind: 'copy' | 'file') {
    if (busy || masked || !valid) return
    setBusy(true)
    setCompleted(undefined)
    setError('')
    const controller = new AbortController()
    request.current = controller
    try {
      const latest = await loadClaims(token, book, view, controller.signal)
      if (controller.signal.aborted) return
      if (!claimsMatch(rows, latest)) throw new ChangedClaims()
      if (kind === 'copy') {
        await navigator.clipboard.writeText(sheetClipboard(lines))
      } else {
        const a = document.createElement('a')
        const url = URL.createObjectURL(reimbursementXlsx(lines))
        const dates = lines.map(line => line.date).sort()
        const period = dates[0].slice(0, 7) === dates[dates.length - 1].slice(0, 7)
          ? dates[0].slice(0, 7) : dates[0] + '_' + dates[dates.length - 1]
        a.href = url
        a.download = period + '_' + t('claimSheet.sheet') + '_' + currency + '.xlsx'
        a.click()
        window.setTimeout(() => URL.revokeObjectURL(url), 1000)
      }
      if (controller.signal.aborted) return
      setCompleted(kind)
      onExported()
    } catch (err) {
      if (!controller.signal.aborted && err instanceof ChangedClaims) onStale()
      if (!controller.signal.aborted) setError(t(err instanceof ChangedClaims ? 'claimSheet.stale'
        : kind === 'copy' ? 'claimSheet.copyFailed' : 'claimSheet.failed'))
    } finally {
      setBusy(false)
    }
  }

  const toggleAll = <input type="checkbox" className={checkbox} aria-label={t('claimSheet.all')}
    checked={picked.size === lines.length} disabled={busy} onChange={e =>
      setPicked(new Set(e.target.checked ? lines.map(line => line.id) : []))} />

  return <>
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <label className="flex items-center gap-2 md:hidden">{toggleAll}{t('claimSheet.all')}</label>
      <span className="text-muted-foreground">{t('claimSheet.selected', { count: picked.size })}</span>
      <Button size="sm" variant="outline" className="gap-1" disabled={busy || picked.size < 2}
        onClick={() => { update(mergeClaims(lines, picked)); setPicked(new Set()) }}>
        <Merge size={15} />{t('claimSheet.merge')}
      </Button>
      <div className="flex w-full min-w-0 items-center gap-2 sm:ml-auto sm:w-auto">
        <Input className="h-9 min-w-0 flex-1 sm:w-56" list={projectId} disabled={busy} value={project}
          aria-label={t('claimSheet.projectName')} placeholder={t('claimSheet.projectName')} maxLength={32767}
          onChange={e => setProject(e.target.value)} />
        <datalist id={projectId}>{projects.map(name => <option key={name} value={name} />)}</datalist>
        <Button variant="outline" size="sm" disabled={busy || !project.trim() || !picked.size}
          onClick={() => update(lines.map(line => picked.has(line.id) ? { ...line, project: project.trim() } : line))}>
          {t('claimSheet.fill')}
        </Button>
      </div>
    </div>
    <div className="min-h-0 overflow-y-auto rounded-xl border">
      <div className={grid + ' sticky top-0 z-10 hidden bg-muted px-3 py-2 text-xs font-medium text-muted-foreground'}>
        {toggleAll}
        <span>{t('claimSheet.date')}</span><span className="pr-2 text-right">{t('claimSheet.amount')}</span>
        <span>{t('claimSheet.project')}</span><span>{t('claimSheet.reason')}</span><span>{t('claimSheet.invoice')}</span>
      </div>
      <div className="divide-y">
        {lines.map((line, i) => {
          const checked = picked.has(line.id)
          const edit = (patch: Partial<Pick<ClaimLine, 'date' | 'project' | 'reason' | 'invoice'>>) =>
            update(lines.map(item => item.id === line.id ? { ...item, ...patch } : item))
          return <div key={line.id} className={'px-3 py-2 ' + (checked ? 'bg-primary/5' : '')}>
            <div className={grid + ' grid grid-cols-[24px_1fr_auto] items-center gap-2'}>
              <input type="checkbox" className={checkbox} checked={checked} disabled={busy}
                aria-label={t('claimSheet.row', { index: i + 1 })} onChange={() => {
                  const next = new Set(picked)
                  if (!next.delete(line.id)) next.add(line.id)
                  setPicked(next)
                }} />
              <Input aria-label={t('claimSheet.date') + ' ' + (i + 1)} type="date" value={line.date}
                min="1900-01-01" max="9999-12-31" className="h-9 min-w-0 px-1.5" disabled={busy}
                onChange={e => edit({ date: e.target.value })} />
              <span className="text-right text-sm font-semibold tabular-nums [overflow-wrap:anywhere] md:pr-2">
                {amountText(line.amountMinor)}
              </span>
              {(['project', 'reason', 'invoice'] as const).map(field =>
                <label key={field} className="col-span-full flex min-w-0 items-center gap-2 md:col-auto">
                  <span className="w-10 shrink-0 text-xs text-muted-foreground md:hidden">{t('claimSheet.' + field)}</span>
                  <Input className="h-9 min-w-0 px-2" aria-label={t('claimSheet.' + field) + ' ' + (i + 1)}
                    disabled={busy} value={line[field]} list={field === 'project' ? projectId : undefined}
                    maxLength={32767} title={line[field]} placeholder={t(field === 'reason' ? 'claimSheet.reasonHint' : 'claimSheet.optional')}
                    onChange={e => edit({ [field]: e.target.value })} />
                </label>)}
            </div>
            {line.parts && <div className="mt-1 flex items-start gap-2 pl-8 text-xs">
              <details className="min-w-0 flex-1">
                <summary className="cursor-pointer py-1 text-primary">{t('claimSheet.sources')} · {t('claimSheet.parts', { count: line.parts.length })}</summary>
                {line.parts.map(part => {
                  const source = originals.get(part.id)
                  return source && <p key={part.id} className="break-words py-0.5 text-muted-foreground">
                    {claimDate(source)} · {source.note || source.category_name} · {amountText(part.amountMinor)}
                  </p>
                })}
              </details>
              <button type="button" className="flex items-center gap-1 py-1 text-primary" disabled={busy}
                onClick={() => {
                  if (editedGroup(line) && !window.confirm(t('claimSheet.discardMerged'))) return
                  update(splitClaim(lines, line.id))
                  const next = new Set(picked)
                  next.delete(line.id)
                  setPicked(next)
                }}>
                <Split size={13} />{t('claimSheet.split')}
              </button>
            </div>}
          </div>
        })}
      </div>
    </div>
    {(masked || !valid || error) && <p role="alert" className="text-sm text-destructive">
      {masked ? t('claimSheet.reveal') : !valid ? t('claimSheet.invalid') : error}
    </p>}
    <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
      <div className="flex flex-wrap items-center gap-2" aria-live="polite">
        <span className="text-muted-foreground">{t('claimSheet.summary', { count: rows.length, lines: lines.length })}</span>
        <span>{t('claimSheet.total')}</span>
        {masked ? '••••••' : <Amount value={total / 100} currency={currency} showCurrency bold compact={false} />}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="sm" disabled={busy} onClick={onBack}>{t('common.back')}</Button>
        <Button variant="outline" size="sm" disabled={busy || !valid || masked} title={t('claimSheet.copyHint')}
          className="gap-1" onClick={() => void output('copy')}>
          {completed === 'copy' ? <Check size={15} /> : <Copy size={15} />}{t('claimSheet.copy')}
        </Button>
        <Button size="sm" disabled={busy || !valid || masked} className="gap-1" onClick={() => void output('file')}>
          {completed === 'file' ? <Check size={15} /> : <Download size={15} />}{t('claimSheet.download')}
        </Button>
      </div>
    </div>
    {completed === 'copy' && <p role="status" className="text-sm text-muted-foreground">{t('claimSheet.copied', { count: lines.length })}</p>}
  </>
}
