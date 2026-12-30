import { useState } from 'react'
import { Plus, X } from 'lucide-react'
import { Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, Input, useT } from '@beecount/ui'
import type { FinancialDetails, ReadCategory } from '@beecount/api-client'
import { defaultFinancialDetails, financialAmounts, type TxForm } from '../forms'

type Line = { key: string; label: string; amount: string }
const blank = (): Line => ({ key: '', label: '', amount: '' })
const cents = (row: Line) => /^\d+(\.\d{1,2})?$/.test(row.amount) ? Math.round(Number(row.amount) * 100) : 0
const money = (value: number) => (value / 100).toFixed(2)

export function ExpenseAllocation({ form, categories, onChange }: {
  form: TxForm; categories: ReadCategory[]; onChange: (next: TxForm) => void
}) {
  const t = useT()
  const details = form.financial_details ?? defaultFinancialDetails
  const [open, setOpen] = useState(false)
  const [splits, setSplits] = useState<Line[]>([])
  const [shares, setShares] = useState<Line[]>([])
  const [payer, setPayer] = useState('')
  const [priority, setPriority] = useState('')
  const active = Boolean(details.splits?.length || details.shares?.length || details.payer)
  const edit = () => {
    setSplits((details.splits ?? []).map(p => ({ key: p.category_id, label: p.category_name, amount: money(p.amount_minor) })))
    setShares((details.shares ?? []).map(p => ({ key: p.name, label: p.name, amount: money(p.amount_minor) })))
    setPayer(details.payer ?? '')
    setPriority(details.refund_category_id ?? '')
    setOpen(true)
  }
  const options = categories.filter(c => c.kind === 'expense')
  const next: FinancialDetails = {
    ...details, payer: payer.trim() || undefined,
    splits: splits.length ? splits.map(p => ({ category_id: p.key, category_name: p.label, amount_minor: cents(p) })) : undefined,
    shares: shares.length ? shares.map(p => ({ name: p.key.trim(), amount_minor: cents(p) })) : undefined,
    refund_category_id: splits.some(row => row.key === priority) && priority ? priority : undefined,
  }
  const paid = Math.round(Number(form.amount) * 100) - details.discount_minor
  const valid = financialAmounts({ ...form, financial_details: next })
  function editor(isSplit: boolean, rows: Line[], update: (next: Line[]) => void) {
    const label = t(isSplit ? 'allocationSplit' : 'allocationShare')
    const patch = (index: number, change: Partial<Line>) =>
      update(rows.map((row, i) => index === i ? { ...row, ...change } : row))
    return <fieldset className="space-y-2">
      <div className="flex items-center gap-2">
        <span className="flex-1 text-sm font-medium">{label}</span>
        {rows.length > 0 && <span className="tabular-nums text-sm">{money(rows.reduce((sum, row) => sum + cents(row), 0))} / {money(paid || 0)}</span>}
        <Button type="button" size="sm" variant="outline" disabled={rows.length >= 50} aria-label={label}
          onClick={() => update(isSplit && !rows.length
            ? [{ ...blank(), key: form.category_id ?? '', label: form.category_name }, blank()] : [...rows, blank()])}><Plus size={15} /></Button>
      </div>
      {rows.map((row, index) => <div key={index} className="grid grid-cols-[minmax(0,1fr)_7rem_auto] items-center gap-2">
        {isSplit ? <select className="h-9 rounded-md border bg-background px-2 text-sm" aria-label={label} value={row.key}
          onChange={e => patch(index, { key: e.target.value, label: options.find(c => c.id === e.target.value)?.name ?? '' })}>
          <option value="">{t('allocationUnassigned')}</option>
          {row.key && !options.some(c => c.id === row.key) && <option value={row.key}>{row.label}</option>}
          {options.map(c => <option key={c.id} value={c.id}>{c.parent_name ? c.parent_name + ' / ' : ''}{c.name}</option>)}
        </select> : <Input value={row.key} aria-label={label} maxLength={80} onChange={e => patch(index, { key: e.target.value })} />}
        <Input aria-label={t('transactions.table.amount')} inputMode="decimal" className="text-expense" value={row.amount} placeholder="0.00"
          onChange={e => patch(index, { amount: e.target.value })} />
        <Button type="button" size="icon" variant="ghost" aria-label={t('recording.clear')}
          onClick={() => update(rows.filter((_, i) => i !== index))}><X size={15} /></Button>
      </div>)}
    </fieldset>
  }
  return <>
    <Button type="button" size="sm" variant={active ? 'default' : 'outline'} onClick={edit}>
      {t('allocationTitle')}{active && ' ✓'}
    </Button>
    {active && !financialAmounts(form) && <span role="alert" className="text-sm text-destructive">{t('allocationInvalid')}</span>}
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-h-[85vh] overflow-auto" onKeyDown={event => event.stopPropagation()}>
        <DialogHeader><DialogTitle>{t('allocationTitle')} · {t('allocationActual')} {money(paid || 0)}</DialogTitle></DialogHeader>
        <p className="text-sm text-muted-foreground">{t('allocationRule')}</p>
        {editor(true, splits, setSplits)}
        {splits.length > 1 && <label className="grid gap-1 text-sm">{t('allocationPriority')}
          <select className="h-9 rounded-md border bg-background px-2" value={next.refund_category_id ?? ''} onChange={e => setPriority(e.target.value)}>
            <option value="">{t('allocationProportional')}</option>
            {splits.filter(row => row.key).map((row, i) => <option key={i} value={row.key}>{row.label}</option>)}
          </select>
        </label>}
        <label className="grid gap-1 text-sm">{t('allocationPayer')}
          <Input maxLength={80} value={payer} placeholder={t('allocationAuthor')} onChange={e => setPayer(e.target.value)} />
        </label>
        {editor(false, shares, setShares)}
        {!valid && <p role="alert" className="text-sm text-destructive">{t('allocationInvalid')}</p>}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => setOpen(false)}>{t('common.cancel')}</Button>
          <Button type="button" variant="outline" onClick={() => { setSplits([]); setShares([]); setPayer(''); setPriority('') }}>{t('recording.clear')}</Button>
          <Button type="button" disabled={!valid} onClick={() => {
            onChange({ ...form, financial_details: next, ...(splits.length ? {
              category_id: splits[0].key, category_name: splits[0].label, category_kind: 'expense' as const,
            } : {}) })
            setOpen(false)
          }}>{t('recording.confirm')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>
}
