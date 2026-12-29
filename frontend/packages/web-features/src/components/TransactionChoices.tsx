import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, CircleSlash, Search } from 'lucide-react'
import type { ReadAccount, ReadCategory, WorkspaceCategory } from '@beecount/api-client'
import { Input, Label, useT } from '@beecount/ui'

import { AccountIcon } from './AccountIcon'
import { CategoryIcon } from './CategoryIcon'
import { CategorySelector } from './CategorySelector'
import { categoryParent } from '../lib/categoryHierarchy'

export function TransactionAccountGrid({
  label, rows, id, name, optional, disabled, excludeId, onSelect,
}: {
  label: string
  rows: readonly ReadAccount[]
  id?: string
  name: string
  optional?: boolean
  disabled: boolean
  excludeId?: string
  onSelect: (account?: ReadAccount) => void
}) {
  const t = useT()
  const grid = useRef<HTMLDivElement>(null)
  const selected = rows.find((row) => id ? row.id === id : !!name && row.name.trim() === name.trim())
  // The parent already applied the asset layout. A saved reference may point to
  // an account that is hidden or no longer exists in the current dictionary.
  const options = rows.filter((row) =>
    row.name.trim() && (!row.hidden || row === selected) && row.id !== excludeId)
  const historical = !selected && Boolean(name || id)
  const tile = 'flex min-h-11 min-w-0 items-center gap-1.5 rounded-[10px] border border-border bg-card px-2 py-1.5 text-left text-[13px] transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-60 aria-pressed:border-primary/60 aria-pressed:bg-secondary aria-pressed:font-medium'

  // Reveal a preselected account without moving the dialog itself.
  useEffect(() => {
    const pane = grid.current
    const cell = pane?.querySelector<HTMLElement>('[aria-pressed="true"]')
    if (!pane || !cell || disabled || !selected?.id) return
    const bounds = pane.getBoundingClientRect()
    const rect = cell.getBoundingClientRect()
    if (rect.top < bounds.top || rect.bottom > bounds.bottom) {
      pane.scrollTop += rect.top - bounds.top - (bounds.height - rect.height) / 2
    }
  }, [selected?.id, disabled, options.length])

  return (
    <div className="min-w-0 space-y-1.5" role="group" aria-label={label}>
      <div className="flex min-w-0 items-center gap-2">
        <Label className="shrink-0">{label}</Label>
        {historical && <span className="truncate text-xs text-muted-foreground">{name || t('common.unknown')}</span>}
      </div>
      <div ref={grid} className="grid max-h-44 grid-cols-[repeat(auto-fill,minmax(min(100%,7rem),1fr))] gap-1.5 overflow-y-auto overscroll-contain">
        {options.map((row) => {
          const active = selected?.id === row.id
          const suffix = [row.card_last_four && '•• ' + row.card_last_four,
            row.hidden && t('accounts.hidden.optionSuffix')].filter(Boolean).join(' ')
          return (
            <button key={row.id} type="button" disabled={disabled} aria-pressed={active}
              className={tile} title={[row.name, suffix].filter(Boolean).join(' ')} onClick={() => onSelect(row)}>
              <AccountIcon type={row.account_type || 'other'} name={row.name} brandIcon={row.brand_icon} bankName={row.bank_name} size={20} />
              <span className="min-w-0">
                <span className="block truncate">{row.name}</span>
                {suffix && <span className="block truncate text-xs text-muted-foreground">{suffix}</span>}
              </span>
              {active && <Check size={14} className="ml-auto shrink-0" aria-hidden />}
            </button>
          )
        })}
        {optional && (
          <button type="button" className={tile} disabled={disabled}
            aria-pressed={!selected && !historical} onClick={() => onSelect()}>
            <CircleSlash size={18} className="shrink-0 text-muted-foreground" aria-hidden />
            <span className="truncate">{t('transactions.placeholder.noAccount')}</span>
            {!selected && !historical && <Check size={14} className="ml-auto shrink-0" aria-hidden />}
          </button>
        )}
      </div>
      {!disabled && !options.length && !historical && (
        <p className="text-xs text-muted-foreground">{t('transactions.editor.noAccounts')}</p>
      )}
    </div>
  )
}

export function TransactionCategoryGrid({
  rows, kind, id, name, loading, iconPreviewUrlByFileId, onSelect,
}: {
  rows: ReadCategory[]
  kind: 'expense' | 'income'
  id?: string
  name: string
  loading: boolean
  iconPreviewUrlByFileId?: Record<string, string>
  onSelect: (category: ReadCategory) => void
}) {
  const t = useT()
  const [search, setSearch] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const choices = useMemo(() => rows.filter((row) => row.kind === kind), [rows, kind])
  const selected = choices.find((row) => id ? row.id === id : row.name.trim() === name.trim())
  const title = (row: ReadCategory) => {
    const parent = categoryParent(row, choices)
    return parent ? parent.name + ' / ' + row.name : row.name
  }
  const query = search.trim().toLowerCase()
  const matches = query ? choices.filter((row) => row.name.toLowerCase().includes(query)) : []
  const choose = (row: ReadCategory) => {
    setSearch('')
    onSelect(row)
  }
  // Scroll only the category pane, never the amount or the outer page.
  useEffect(() => {
    const pane = list.current
    if (!pane) return
    if (query) {
      pane.scrollTop = 0
      return
    }
    const frame = requestAnimationFrame(() => {
      const cell = pane.querySelector('[aria-pressed="true"]')
      if (!cell) return
      const bounds = pane.getBoundingClientRect()
      const rect = cell.getBoundingClientRect()
      if (rect.top < bounds.top || rect.bottom > bounds.bottom) {
        pane.scrollTop += rect.top - bounds.top - (bounds.height - rect.height) / 2
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [query, selected?.id, loading])

  return (
    <section className="min-w-0 space-y-3" aria-label={t('transactions.table.category')}>
      <div className="flex min-h-5 items-center gap-2">
        <Label className="shrink-0">{t('transactions.table.category')}</Label>
        <span className="truncate text-sm font-medium text-primary" aria-live="polite">
          {selected ? title(selected) : name || t('transactions.error.categoryRequired')}
        </span>
      </div>
      <div className="relative">
        <Search size={16} aria-hidden className="absolute left-3 top-3 text-muted-foreground" />
        <Input type="search" value={search} className="pl-9" disabled={loading}
          aria-label={t('transactions.editor.findCategory')} placeholder={t('transactions.editor.findCategory')}
          onChange={(e) => setSearch(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.nativeEvent.isComposing && matches[0]) {
              e.preventDefault()
              choose(matches[0])
            }
          }} />
      </div>
      <div ref={list} className="max-h-52 overflow-y-auto overscroll-contain p-1 md:max-h-[min(48vh,25rem)]">
        {loading ? (
          <p className="py-8 text-center text-sm text-muted-foreground">{t('common.loading')}</p>
        ) : query ? (
          matches.length ? matches.map((row) => (
            <button key={row.id} type="button" aria-pressed={selected?.id === row.id} onClick={() => choose(row)}
              className="flex w-full items-center gap-3 rounded-md px-3 py-2 text-left text-sm hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-secondary">
              <CategoryIcon icon={row.icon} fallbackLabel={row.name} iconType={row.icon_type}
                iconCloudFileId={row.icon_cloud_file_id} iconPreviewUrlByFileId={iconPreviewUrlByFileId} size={20} />
              <span className="truncate">{title(row)}</span>
            </button>
          )) : <p className="py-8 text-center text-sm text-muted-foreground">{t('transactions.editor.noCategories')}</p>
        ) : (
          <CategorySelector kind={kind} rows={choices as WorkspaceCategory[]} selectedId={selected?.id}
            iconPreviewUrlByFileId={iconPreviewUrlByFileId} emptyText={t('categories.empty.byType')}
            onSelect={choose} className="[&_button:focus-visible]:ring-2 [&_button:focus-visible]:ring-ring" />
        )}
      </div>
    </section>
  )
}
