import { useEffect, useMemo, useRef, useState } from 'react'
import { Search } from 'lucide-react'
import type { ReadAccount, ReadCategory, WorkspaceCategory } from '@beecount/api-client'
import { Input, Label, Select, SelectContent, SelectItem, SelectTrigger, SelectValue, useT } from '@beecount/ui'

import { AccountIcon } from './AccountIcon'
import { CategoryIcon } from './CategoryIcon'
import { CategorySelector } from './CategorySelector'
import { categoryParent } from '../lib/categoryHierarchy'

export function TransactionAccountSelect({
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
  const selected = rows.find((row) => id ? row.id === id : row.name.trim() === name.trim())
  const options = rows
    .filter((row) => row.name.trim() && (!row.hidden || row === selected) && row.id !== excludeId)
    .sort((a, b) => a.name.localeCompare(b.name))
  const value = selected ? 'id:' + selected.id : (name || id) ? 'historical' : optional ? 'none' : ''
  return (
    <div className="min-w-0 space-y-1">
      <Label>{label}</Label>
      <Select value={value} disabled={disabled} onValueChange={(next) => {
        if (next === 'none') onSelect()
        else if (next.startsWith('id:')) onSelect(options.find((row) => 'id:' + row.id === next))
      }}>
        <SelectTrigger aria-label={label} className="gap-2 [&>span]:min-w-0 [&>span]:truncate">
          <SelectValue placeholder={label} />
        </SelectTrigger>
        <SelectContent className="max-w-[min(90vw,26rem)]">
          {optional && <SelectItem value="none">{t('transactions.placeholder.noAccount')}</SelectItem>}
          {value === 'historical' && <SelectItem disabled value="historical">{name || t('common.unknown')}</SelectItem>}
          {options.map((row) => (
            <SelectItem key={row.id} value={'id:' + row.id} textValue={row.name}>
              <span className="flex min-w-0 items-center gap-2">
                <AccountIcon type={row.account_type || 'other'} name={row.name} brandIcon={row.brand_icon} bankName={row.bank_name} size={20} />
                <span className="truncate">{row.name}</span>
                {row.card_last_four && <span className="shrink-0 text-xs text-muted-foreground">•• {row.card_last_four}</span>}
                {row.hidden && <span className="shrink-0 text-xs text-muted-foreground">{t('accounts.hidden.optionSuffix')}</span>}
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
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
              className="flex w-full items-center gap-3 rounded-md px-3 py-2 text-left text-sm hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-pressed:bg-primary/15">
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
