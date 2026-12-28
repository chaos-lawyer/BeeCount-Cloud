import { useMemo, useState } from 'react'
import { ArrowDown, ArrowLeft, ArrowUp, ChevronRight, GripVertical } from 'lucide-react'

import type { AccountGroups, ReadAccount } from '@beecount/api-client'
import { Button, useT } from '@beecount/ui'
import { AccountGroupIcon, AccountIcon, buildAccountSections } from '@beecount/web-features'

import { reorderVisible } from '../../lib/accountGroups'

export function AccountOrderEditor({ rows, layout, disabled, onChange }: {
  rows: ReadAccount[]
  layout: AccountGroups
  disabled: boolean
  onChange: (layout: AccountGroups) => void
}) {
  const t = useT()
  const [groupId, setGroupId] = useState<string | null>(null)
  const [dragging, setDragging] = useState<string | null>(null)
  const [target, setTarget] = useState<string | null>(null)
  const sections = useMemo(() => buildAccountSections(rows, layout, t, {
    includeEmpty: true, includeHiddenSlots: true
  }), [rows, layout, t])
  const group = sections.find((section) => section.id === groupId && section.rows.length)
  const items = group?.rows ?? sections

  function move(from: number, to: number) {
    if (disabled || from < 0 || from === to) return
    const field = group ? 'account_order' : 'group_order'
    const ids = items.map((item) => item.id)
    onChange({ ...layout, [field]: reorderVisible(layout[field], ids, from, to, group?.accountSlots) })
  }

  function endDrag() {
    setDragging(null)
    setTarget(null)
  }

  return (
    <>
      {group ? (
        <Button variant="ghost" size="sm" className="w-fit max-w-full gap-2" disabled={disabled}
          onClick={() => setGroupId(null)}>
          <ArrowLeft size={16} aria-hidden />{t('accounts.groups.back')}
          <span className="truncate text-muted-foreground">{group.name}</span>
        </Button>
      ) : null}
      <ol key={group?.id ?? ''} className="min-h-0 divide-y overflow-y-auto rounded-xl border text-sm">
        {items.map((item, index) => (
          <li key={item.id}
            className={`flex items-center gap-1 px-1 py-1 sm:gap-2 sm:px-2 ${target === item.id ? 'bg-primary/15' : ''}`}
            draggable={!disabled && items.length > 1}
            onDragStart={(event) => {
              event.dataTransfer.effectAllowed = 'move'
              event.dataTransfer.setData('text/plain', item.id)
              setDragging(item.id)
            }}
            onDragOver={(event) => {
              if (!dragging || disabled) return
              event.preventDefault()
              setTarget(item.id)
            }}
            onDrop={(event) => {
              event.preventDefault()
              move(items.findIndex((entry) => entry.id === dragging), index)
              endDrag()
            }}
            onDragEnd={endDrag}
          >
            <GripVertical size={16} aria-hidden className="shrink-0 cursor-grab text-muted-foreground" />
            {'rows' in item ? (
              <button type="button" disabled={disabled || !item.rows.length} onClick={() => setGroupId(item.id)}
                className="flex min-w-0 flex-1 items-center gap-2 rounded-lg px-1 py-2 text-left enabled:hover:bg-muted">
                <AccountGroupIcon icon={item.icon} preset={item.preset} size={22} />
                <span className="flex-1 truncate font-medium">{item.name}</span>
                <span className="text-xs text-muted-foreground">{item.rows.length}</span>
                <ChevronRight size={16} aria-hidden className={`shrink-0 text-muted-foreground ${item.rows.length ? '' : 'invisible'}`} />
              </button>
            ) : (
              <div className="flex min-w-0 flex-1 items-center gap-2 px-1 py-1">
                <AccountIcon type={item.account_type || 'other'} brandIcon={item.brand_icon}
                  bankName={item.bank_name} name={item.name} size={22} />
                <div className="min-w-0">
                  <div className="truncate">{item.name}</div>
                  <div className="truncate text-xs text-muted-foreground">
                    {[item.currency, item.card_last_four && '•• ' + item.card_last_four].filter(Boolean).join(' · ')}
                  </div>
                </div>
              </div>
            )}
            <Button variant="ghost" size="icon" className="shrink-0" disabled={disabled || index === 0}
              aria-label={t('accounts.groups.up', { name: item.name })} onClick={() => move(index, index - 1)}>
              <ArrowUp size={16} aria-hidden />
            </Button>
            <Button variant="ghost" size="icon" className="shrink-0" disabled={disabled || index === items.length - 1}
              aria-label={t('accounts.groups.down', { name: item.name })} onClick={() => move(index, index + 1)}>
              <ArrowDown size={16} aria-hidden />
            </Button>
          </li>
        ))}
      </ol>
    </>
  )
}
