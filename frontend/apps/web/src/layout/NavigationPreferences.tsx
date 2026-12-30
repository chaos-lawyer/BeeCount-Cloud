import { createContext, useContext, useRef, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, GripVertical } from 'lucide-react'
import {
  Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, useT,
} from '@beecount/ui'
import { useNavigationSync } from '../hooks/useNavigationSync'
import { serializeItems } from '../lib/navigationSync'
import { defaultNavigation, moveNavItem, type TopNavItem } from '../lib/topNavigation'

type NavigationState = {
  items: TopNavItem[]
  icons: Map<string, string>
  defaultLedgerId: string | null
  saveDefaultLedger: (ledgerId: string | null) => void
  saveIcon: (ledgerId: string, icon: string) => void
  edit: (trigger: HTMLElement) => void
}

const NavigationContext = createContext<NavigationState | null>(null)

export function useNavigationPreferences() {
  const navigation = useContext(NavigationContext)
  if (!navigation) throw new Error('NavigationPreferences must wrap this view')
  return navigation
}

export function NavigationPreferences({ userId, children }: { userId: string | null; children: ReactNode }) {
  const { items, icons, defaultLedgerId, edit: update } = useNavigationSync(userId)
  const [editing, setEditing] = useState(false)
  const trigger = useRef<HTMLElement | null>(null)

  function edit(button: HTMLElement) {
    trigger.current = button
    setEditing(true)
  }

  function save(next: TopNavItem[]) {
    update({ web_navigation: serializeItems(next) })
    setEditing(false)
  }

  function saveIcon(ledgerId: string, icon: string) {
    update({ ledger_icons: { [ledgerId]: icon || null } })
  }

  function saveDefaultLedger(ledgerId: string | null) {
    update({ default_ledger_id: ledgerId })
  }

  return (
    <NavigationContext.Provider value={{ items, edit, icons, saveIcon, defaultLedgerId, saveDefaultLedger }}>
      {children}
      {editing && (
        <NavigationEditor items={items} onSave={save} onCancel={() => setEditing(false)}
          onClose={() => trigger.current?.focus()} />
      )}
    </NavigationContext.Provider>
  )
}

function NavigationEditor({ items, onSave, onCancel, onClose }: {
  items: TopNavItem[]
  onSave: (next: TopNavItem[]) => void
  onCancel: () => void
  onClose: () => void
}) {
  const t = useT()
  const [draft, setDraft] = useState(items)
  const [dragging, setDragging] = useState<TopNavItem['key'] | null>(null)
  const [target, setTarget] = useState<number | null>(null)
  function resetDrag() {
    setDragging(null)
    setTarget(null)
  }

  return (
    <Dialog open onOpenChange={open => { if (!open) onCancel() }}>
      <DialogContent className="flex max-h-[88dvh] max-w-md flex-col p-4 sm:p-6"
        onCloseAutoFocus={event => { event.preventDefault(); onClose() }}>
        <DialogHeader>
          <DialogTitle className="pr-6">{t('navigation.edit')}</DialogTitle>
          <DialogDescription>{t('navigation.hint')}</DialogDescription>
        </DialogHeader>
        <ol className="min-h-0 divide-y overflow-y-auto overscroll-contain rounded-xl border py-1">
          {draft.map(({ key, visible, labelKey }, index) => {
            const label = t(labelKey)
            return (
              <li key={key} className={`flex items-center gap-1 px-2 py-1 text-sm ${target === index ? 'bg-secondary' : ''}`}
                draggable onDragStart={event => {
                  event.dataTransfer.effectAllowed = 'move'
                  event.dataTransfer.setData('text/plain', key)
                  setDragging(key)
                }}
                onDragOver={event => {
                  if (!dragging) return
                  event.preventDefault()
                  setTarget(index)
                }}
                onDrop={event => {
                  event.preventDefault()
                  if (dragging) setDraft(moveNavItem(draft, dragging, index))
                  resetDrag()
                }}
                onDragEnd={resetDrag}>
                <GripVertical size={16} className="shrink-0 cursor-grab text-muted-foreground" aria-hidden />
                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-1 py-2">
                  <input type="checkbox" checked={visible} className="size-4 shrink-0 accent-foreground"
                    onChange={() => setDraft(draft.map(item => item.key === key ? { ...item, visible: !visible } : item))} />
                  <span className={visible ? 'font-medium' : 'text-muted-foreground'}>{label}</span>
                </label>
                {([-1, 1] as const).map(step => {
                  const Icon = step < 0 ? ArrowUp : ArrowDown
                  return (
                    <Button key={step} type="button" variant="ghost" size="icon" className="size-9 shrink-0"
                      aria-label={t(step < 0 ? 'accounts.groups.up' : 'accounts.groups.down', { name: label })}
                      disabled={index + step < 0 || index + step >= draft.length}
                      onClick={() => setDraft(moveNavItem(draft, key, index + step))}>
                      <Icon aria-hidden size={16} />
                    </Button>
                  )
                })}
              </li>
            )
          })}
        </ol>
        <DialogFooter className="flex-wrap">
          <Button variant="ghost" size="sm" type="button" className="mr-auto px-2" onClick={() => setDraft(defaultNavigation())}>
            {t('navigation.reset')}
          </Button>
          <Button variant="outline" size="sm" type="button" onClick={onCancel}>{t('common.cancel')}</Button>
          <Button size="sm" type="button" onClick={() => onSave(draft)}>{t('common.save')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
