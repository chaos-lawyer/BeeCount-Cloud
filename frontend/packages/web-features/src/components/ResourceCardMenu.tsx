import { Ellipsis, Eye, Pencil, Scale, Trash2 } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  useT,
} from '@beecount/ui'

type Props = {
  name: string
  onDetail?: () => void
  onAdjustBalance?: () => void
  onEdit?: () => void
  onDelete?: () => void
}

/** Keep menu clicks (including events from the portal) out of the card's open handler. */
export function ResourceCardMenu({ name, onDetail, onAdjustBalance, onEdit, onDelete }: Props) {
  const t = useT()
  if (!onDetail && !onAdjustBalance && !onEdit && !onDelete) return null
  const label = t('recon.more', { name })
  const actions = [
    { action: onDetail, label: t('categories.action.viewDetail'), Icon: Eye },
    { action: onAdjustBalance, label: t('accounts.button.adjustBalance'), Icon: Scale },
    { action: onEdit, label: t('common.edit'), Icon: Pencil },
    { action: onDelete, label: t('common.delete'), Icon: Trash2, destructive: true },
  ]
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={label}
          title={label}
          onClick={(event) => event.stopPropagation()}
          className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-muted"
        >
          <Ellipsis size={18} aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-36 rounded-xl p-1.5" onClick={(event) => event.stopPropagation()}>
        {actions.map(({ action, label, Icon, destructive }) => action && (
          <DropdownMenuItem key={label} onSelect={action}
            className={`min-h-9 cursor-pointer gap-2 rounded-lg ${destructive
              ? 'text-destructive focus:bg-destructive/10 focus:text-destructive'
              : 'focus:bg-muted focus:text-foreground'}`}>
            <Icon size={15} aria-hidden />{label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
