import { transactionAmountClass } from '@beecount/web-features'
import { useDialogAmounts } from './useDialogAmounts'
import { useState } from 'react'
import type { BatchEdit, ReadCategory, ReadTag, ReadTransaction } from '@beecount/api-client'
import { Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, useT } from '@beecount/ui'

export function BatchEditDialog({ hideAmounts, rows, hidden, tags, categories, disabled, onClose, onApply }: {
  hideAmounts: boolean; rows: ReadTransaction[]; hidden: number; tags: ReadTag[]; categories: ReadCategory[]
  disabled: boolean; onClose: () => void; onApply: (patch: BatchEdit) => void
}) {
  const t = useT()
  const { masked, toggle } = useDialogAmounts(hideAmounts)
  const [mode, setMode] = useState<BatchEdit['mode']>('append')
  const [chosen, setChosen] = useState<string[]>([])
  const [category, setCategory] = useState('')
  const compatible = rows.every(row => row.tx_type === rows[0].tx_type && row.tx_type !== 'transfer' &&
    !row.financial_details?.splits && !row.financial_details?.settlement_kind)
  const names = tags.filter(tag => chosen.includes(tag.id)).map(tag => tag.name)
  const next = categories.find(c => c.id === category && c.kind === rows[0]?.tx_type)
  const allowed = mode === 'category' ? compatible && next : names.length > 0 && names.length === chosen.length
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="max-h-[85vh] overflow-auto">
      <DialogHeader className="flex-row items-center gap-2 pr-6"><DialogTitle>{t('txBatch.edit')} · {t('txBatch.selectedCount', { count: rows.length })}</DialogTitle>{toggle}</DialogHeader>
      {hidden > 0 && <p className="text-sm font-medium">{t('txBatch.hidden', { visible: rows.length - hidden, hidden })}</p>}
      <div className="flex flex-wrap gap-2">
        {(['append', 'remove', 'replace', 'category'] as const).map(key =>
          <Button type="button" size="sm" key={key} variant={mode === key ? 'default' : 'outline'}
            aria-pressed={mode === key} onClick={() => setMode(key)}>{t('txBatch.' + key)}</Button>)}
      </div>
      {mode === 'category' ? compatible ? (
        <select className="rounded-md border bg-background p-2 text-sm" value={category} aria-label={t('txBatch.category')}
          onChange={event => setCategory(event.target.value)}>
          <option value="">{t('allocationUnassigned')}</option>
          {categories.filter(c => c.kind === rows[0]?.tx_type).map(c =>
            <option key={c.id} value={c.id}>{c.parent_name ? c.parent_name + ' / ' : ''}{c.name}</option>)}
        </select>
      ) : <p role="alert" className="text-sm">{t('txBatch.incompatible')}</p> : (
        <div className="flex max-h-40 flex-wrap gap-1 overflow-auto">
          {tags.map(tag => <Button type="button" key={tag.id} size="sm" aria-pressed={chosen.includes(tag.id)}
            variant={chosen.includes(tag.id) ? 'default' : 'outline'}
            onClick={() => setChosen(prev => prev.includes(tag.id) ? prev.filter(k => k !== tag.id) : [...prev, tag.id])}>
            {tag.name}</Button>)}
          {!tags.length && <span>{t('allocationUnassigned')}</span>}
        </div>
      )}
      <ul className="max-h-56 divide-y overflow-auto text-sm">
        {rows.map(row => {
          const before = row.tags_list || []
          const removed = before.filter(name => mode === 'replace' ? !names.includes(name) : mode === 'remove' && names.includes(name))
          const after = mode === 'replace' ? names : mode === 'append' ? [...new Set([...before, ...names])] : before.filter(n => !removed.includes(n))
          return <li key={row.id} className="space-y-1 py-2">
            <p className="truncate">{row.note || row.category_name} · <span className={transactionAmountClass(row, masked)}>{row.currency_code} {masked ? '••••••' : row.amount.toFixed(2)}</span></p>
            <p className="text-muted-foreground">{mode === 'category'
              ? <>{row.category_name || '—'} → {next?.name || '—'}</>
              : <>{before.join(', ') || '—'} → {after.join(', ') || '—'}</>}</p>
            {!!removed.length && mode !== 'category' && <p className="text-destructive">− {removed.join(', ')}</p>}
          </li>
        })}
      </ul>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>{t('common.cancel')}</Button>
        <Button type="button" disabled={disabled || !allowed} onClick={() =>
          onApply(mode === 'category' ? { mode, category_id: category } : { mode, tag_ids: chosen })}>
          {t('recording.confirm')}</Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
}
