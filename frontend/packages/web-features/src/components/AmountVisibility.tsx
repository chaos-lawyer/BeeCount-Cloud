import { Eye, EyeOff } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useT } from '@beecount/ui'

export function AmountVisibilityButton({ hidden, onToggle }: { hidden: boolean; onToggle: () => void }) {
  const t = useT()
  const label = t(hidden ? 'home.showAmounts' : 'home.hideAmounts')
  const Icon = hidden ? EyeOff : Eye
  return (
    <button type="button" aria-label={label} title={label} aria-pressed={hidden} onClick={onToggle}
      className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground">
      <Icon className="size-[19px]" aria-hidden />
    </button>
  )
}

// Revealing amounts to verify an edit only affects this instance of the dialog.
// The list, saved privacy preference, and next opening remain masked.
export function useDialogAmounts(hidden: boolean, open = true) {
  const [revealed, setRevealed] = useState(false)
  useEffect(() => {
    if (!open || !hidden) setRevealed(false)
  }, [hidden, open])
  const masked = hidden && !revealed
  const toggle = hidden && (
    <AmountVisibilityButton hidden={masked} onToggle={() => setRevealed(value => !value)} />
  )
  return { masked, toggle }
}
