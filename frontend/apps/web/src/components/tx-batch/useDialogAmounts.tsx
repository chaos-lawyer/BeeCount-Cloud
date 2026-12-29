import { useEffect, useState } from 'react'
import { AmountVisibilityButton } from '../AmountVisibility'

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
