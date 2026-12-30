import { useRef, useState } from 'react'
import { BookOpen, BookOpenCheck, ChevronDown, Image, Plus, Star, Users } from 'lucide-react'
import {
  Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem,
  DropdownMenuSeparator, DropdownMenuTrigger, useT,
} from '@beecount/ui'
import { AccountGroupIcon, AccountIconPicker, isValidAccountIcon } from '@beecount/web-features'

import { useNavigationPreferences } from './NavigationPreferences'
import { useLedgers } from '../context/LedgersContext'

function LedgerIcon({ value, size = 17 }: { value?: string; size?: number }) {
  return value ? <AccountGroupIcon icon={value} size={size} />
    : <BookOpen aria-hidden size={size} className="shrink-0 text-muted-foreground" />
}

export function LedgerSwitcher({ onCreate, onManage }: { onCreate: () => void; onManage: () => void }) {
  const { icons, saveIcon, defaultLedgerId } = useNavigationPreferences()
  const { ledgers, currentLedger, setActiveLedgerId } = useLedgers()
  const t = useT()
  const trigger = useRef<HTMLButtonElement>(null)
  const [draft, setDraft] = useState<{ id: string; name: string; icon: string } | null>(null)
  const [uploading, setUploading] = useState(false)

  function save() {
    if (!draft) return
    saveIcon(draft.id, draft.icon)
    setDraft(null)
  }

  const chooser = 'inline-flex h-9 min-w-0 items-center gap-1.5 rounded-lg px-1.5 text-sm font-medium hover:bg-muted md:max-w-[16vw] min-[1200px]:max-w-[13rem] md:px-2.5'
  if (!ledgers.length) return (
    <button type="button" className={chooser} onClick={onCreate}>
      <Plus size={16} aria-hidden className="shrink-0" /><span className="truncate">{t('shell.ledger.empty')}</span>
    </button>
  )

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" aria-label={t('shell.ledger')} className={chooser} ref={trigger} title={currentLedger?.ledger_name}>
            <span className="hidden shrink-0 min-[400px]:inline-flex">
              <LedgerIcon value={icons.get(currentLedger?.ledger_id ?? '')} />
            </span>
            <span className="truncate">{currentLedger?.ledger_name || t('shell.ledger')}</span>
            {currentLedger?.is_shared && <Users className="hidden shrink-0 sm:block" size={14} aria-hidden />}
            <ChevronDown size={14} aria-hidden className="shrink-0 text-muted-foreground" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" collisionPadding={10} sideOffset={10}
          className="max-h-[var(--radix-dropdown-menu-content-available-height)] w-64 overflow-y-auto rounded-xl p-1.5 shadow-lg">
          <DropdownMenuRadioGroup value={currentLedger?.ledger_id ?? ''} onValueChange={setActiveLedgerId}>
            {ledgers.map(ledger => (
              <DropdownMenuRadioItem key={ledger.ledger_id} value={ledger.ledger_id} title={ledger.ledger_name}
                className="gap-2 rounded-lg py-2 focus:bg-muted focus:text-foreground data-[state=checked]:bg-secondary data-[state=checked]:text-secondary-foreground">
                <LedgerIcon value={icons.get(ledger.ledger_id)} />
                <span className="min-w-0 flex-1 truncate">{ledger.ledger_name}</span>
                {ledger.is_member !== false && defaultLedgerId === ledger.ledger_id && (
                  <Star size={13} role="img" aria-label={t('ledgers.default')} className="shrink-0 fill-current text-primary" />
                )}
                {ledger.is_shared && <span className="inline-flex shrink-0 items-center gap-1 text-xs">
                  <Users size={14} aria-hidden />{ledger.member_count || 1}
                </span>}
                <span className="text-xs text-muted-foreground">{ledger.currency}</span>
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          {currentLedger && (
            <DropdownMenuItem className="gap-2 rounded-lg py-2 focus:bg-muted focus:text-foreground"
              onSelect={() => setDraft({ id: currentLedger.ledger_id, name: currentLedger.ledger_name, icon: icons.get(currentLedger.ledger_id) ?? '' })}>
              <Image size={16} aria-hidden />{t('navigation.ledgerIcon')}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem className="gap-2 rounded-lg py-2 focus:bg-muted focus:text-foreground" onSelect={onManage}>
            <BookOpenCheck size={16} aria-hidden />{t('navigation.manageLedgers')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog open={!!draft} onOpenChange={open => { if (!open) setDraft(null) }}>
        <DialogContent className="max-h-[90dvh] max-w-md overflow-y-auto p-4 sm:p-6"
          onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus() }}>
          <DialogHeader>
            <DialogTitle>{t('navigation.ledgerIcon')}</DialogTitle>
            <DialogDescription>{t('navigation.ledgerIconHint')}</DialogDescription>
          </DialogHeader>
          {draft && (
            <div className="min-w-0 break-words">
              <AccountIconPicker label={draft.name} value={draft.icon} onUploading={setUploading}
                onChange={icon => setDraft({ ...draft, icon })} preview={<LedgerIcon value={draft.icon} size={32} />} />
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" size="sm" type="button" onClick={() => setDraft(null)}>{t('common.cancel')}</Button>
            <Button size="sm" type="button" disabled={uploading || !isValidAccountIcon(draft?.icon)} onClick={save}>
              {t('common.save')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
