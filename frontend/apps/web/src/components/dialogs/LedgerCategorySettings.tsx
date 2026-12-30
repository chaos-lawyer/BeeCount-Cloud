import { useMemo, useState } from 'react'
import { BookOpen, ChevronDown, ChevronUp, RotateCcw } from 'lucide-react'
import {
  fetchReadLedgerDetail, updateLedgerMeta,
  type LedgerCategoryPreferences, type ReadCategory, type ReadLedger,
} from '@beecount/api-client'
import {
  Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue, useT, useToast,
} from '@beecount/ui'
import { CategoryIcon, ledgerCategoryGroups, moveLedgerCategory, useSingleFlight } from '@beecount/web-features'
import { useAuth } from '../../context/AuthContext'
import { useLedgers } from '../../context/LedgersContext'
import { localizeError } from '../../i18n/errors'

const defaults: LedgerCategoryPreferences = { disabled: [], order: [] }
const same = (a: LedgerCategoryPreferences, b: LedgerCategoryPreferences) =>
  JSON.stringify([a.disabled, a.order]) === JSON.stringify([b.disabled, b.order])

type Draft = { id: string; initial: LedgerCategoryPreferences; value: LedgerCategoryPreferences }

export function LedgerCategorySettings({ rows, iconPreviews }: {
  rows: ReadCategory[]; iconPreviews: Record<string, string>
}) {
  const t = useT()
  const { token } = useAuth()
  const { ledgers, activeLedgerId, refreshLedgers } = useLedgers()
  const toast = useToast()
  const { guard, saving } = useSingleFlight()
  const [draft, setDraft] = useState<Draft>()
  const [kind, setKind] = useState<'expense' | 'income'>('expense')
  const owners = ledgers.filter(l => l.role === 'owner' && l.is_member !== false)
  const ledger = owners.find(l => l.ledger_id === draft?.id)
  const value = draft?.value ?? defaults
  const dirty = !!draft && !same(draft.initial, value)
  const disabled = useMemo(() => new Set(value.disabled), [value.disabled])
  const { topLevels, childrenByParent } = useMemo(
    () => ledgerCategoryGroups(rows, kind, value.order), [rows, kind, value.order],
  )
  if (!owners.length) return null

  function open(target: ReadLedger) {
    const initial = target.category_preferences ?? defaults
    setDraft({ id: target.ledger_id, initial, value: initial })
    setKind('expense')
  }
  function change(next: LedgerCategoryPreferences) {
    if (draft && !saving) setDraft({ ...draft, value: next })
  }
  async function save() {
    if (!draft || !ledger || !dirty) return
    try {
      // Compare only this field. A concurrent rename or transaction must not discard a draft.
      const fresh = await fetchReadLedgerDetail(token, draft.id)
      if (!fresh.category_preferences) {
        toast.error(t('categories.ledger.upgrade'))
        return
      }
      if (!same(fresh.category_preferences, draft.initial)) {
        toast.error(t('categories.ledger.conflict'))
        void refreshLedgers().catch(() => {})
        return
      }
      await updateLedgerMeta(token, draft.id, fresh.source_change_id, { category_preferences: value })
      setDraft(undefined)
      toast.success(t('ledgers.notice.updated'))
      void refreshLedgers().catch(() => toast.warning(t('categories.ledger.refreshFailed')))
    } catch (error) {
      toast.error(localizeError(error, t), t('notice.error'))
    }
  }

  function rowControls(row: ReadCategory, siblings: ReadCategory[], index: number, parent?: ReadCategory) {
    const inherited = !!parent && disabled.has(parent.id)
    const name = parent ? parent.name + ' / ' + row.name : row.name
    return (
      <div key={row.id} className={'flex min-w-0 items-center gap-1 py-1 pr-1 hover:bg-muted/50 ' +
        (parent ? 'pl-8' : 'pl-3 font-medium')}>
        <label className={'flex min-w-0 flex-1 items-center gap-2 py-1.5 text-sm ' +
          (inherited ? 'text-muted-foreground' : 'cursor-pointer')}>
          <input type="checkbox" className="h-4 w-4 shrink-0 accent-primary" aria-label={name}
            checked={!inherited && !disabled.has(row.id)} disabled={saving || inherited}
            onChange={e => change({ ...value, disabled: e.target.checked
              ? value.disabled.filter(id => id !== row.id) : [...value.disabled, row.id] })} />
          <CategoryIcon icon={row.icon} iconType={row.icon_type} iconCloudFileId={row.icon_cloud_file_id}
            iconPreviewUrlByFileId={iconPreviews} fallbackLabel={row.name} size={18} />
          <span className="truncate">{row.name}</span>
        </label>
        {[-1, 1].map(step => {
          const title = t(step < 0 ? 'categories.sort.movePrev' : 'categories.sort.moveNext')
          return <Button type="button" size="icon" variant="ghost" key={step} className="h-8 w-8 shrink-0"
            title={title} aria-label={title + ' · ' + name}
            disabled={saving || inherited || !siblings[index + step]}
            onClick={() => change(moveLedgerCategory(value, siblings, index, index + step))}>
            {step < 0 ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
          </Button>
        })}
      </div>
    )
  }

  return <>
    <Button type="button" size="sm" variant="outline"
      onClick={() => open(owners.find(l => l.ledger_id === activeLedgerId) ?? owners[0])}>
      <BookOpen size={15} />{t('categories.ledger.title')}
    </Button>
    <Dialog open={!!draft && !!ledger} onOpenChange={open => { if (!open && !saving) setDraft(undefined) }}>
      <DialogContent className="flex max-h-[90dvh] flex-col gap-3 p-4 sm:p-6">
        <DialogHeader>
          <DialogTitle>{t('categories.ledger.title')}</DialogTitle>
          <DialogDescription>{t('categories.ledger.hint')}</DialogDescription>
        </DialogHeader>
        <Select value={draft?.id} disabled={saving || dirty}
          onValueChange={id => { const target = owners.find(l => l.ledger_id === id); if (target) open(target) }}>
          <SelectTrigger aria-label={t('shell.ledger')} className="shrink-0"><SelectValue /></SelectTrigger>
          <SelectContent>{owners.map(l =>
            <SelectItem value={l.ledger_id} key={l.ledger_id}>{l.ledger_name || l.ledger_id}</SelectItem>)}
          </SelectContent>
        </Select>
        <div className="flex gap-1">
          {(['expense', 'income'] as const).map(type =>
            <Button size="sm" key={type} variant={kind === type ? 'default' : 'ghost'}
              aria-pressed={kind === type} onClick={() => setKind(type)}>{t('enum.txType.' + type)}</Button>)}
        </div>
        <div key={kind + draft?.id} className="min-h-0 divide-y overflow-y-auto overscroll-contain rounded-xl border">
          {topLevels.map((parent, index) =>
            <div key={parent.id}>
              {rowControls(parent, topLevels, index)}
              {childrenByParent[parent.id]?.map((child, i, siblings) => rowControls(child, siblings, i, parent))}
            </div>)}
          {!topLevels.length && <p className="p-4 text-sm text-muted-foreground">{t('categories.empty.byType')}</p>}
        </div>
        <DialogFooter className="flex-wrap">
          <Button variant="ghost" className="mr-auto" size="sm" disabled={saving || same(value, defaults)}
            onClick={() => change(defaults)}><RotateCcw size={14} />{t('categories.ledger.reset')}</Button>
          <Button variant="outline" size="sm" disabled={saving} onClick={() => setDraft(undefined)}>{t('common.cancel')}</Button>
          <Button size="sm" disabled={saving || !dirty} onClick={() => void guard(save)}>{t('common.save')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  </>
}
