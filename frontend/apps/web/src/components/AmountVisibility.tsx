import { Eye, EyeOff } from 'lucide-react'
import { useSyncExternalStore } from 'react'
import { useT } from '@beecount/ui'
import { useAuth } from '../context/AuthContext'

// The overview, transactions, search and detail dialog can be mounted together.
// A storage event covers other tabs. Changes in this tab need their own signal.
const visibilityEvent = 'beecount:amount-visibility'
const sessionOnly = new Map<string, boolean>()

function subscribe(update: () => void) {
  window.addEventListener('storage', update)
  window.addEventListener(visibilityEvent, update)
  return () => {
    window.removeEventListener('storage', update)
    window.removeEventListener(visibilityEvent, update)
  }
}

export function useAmountVisibility(): [boolean, () => void] {
  const { sessionUserId } = useAuth()
  const key = 'beecount.hideAmounts:' + sessionUserId
  const read = () => {
    if (sessionOnly.has(key)) return sessionOnly.get(key)!
    try { return localStorage.getItem(key) === '1' } catch { return false }
  }
  const hidden = useSyncExternalStore(subscribe, read, read)
  const toggle = () => {
    const next = !read()
    try {
      localStorage.setItem(key, next ? '1' : '0')
      sessionOnly.delete(key)
    } catch {
      sessionOnly.set(key, next)
    }
    window.dispatchEvent(new Event(visibilityEvent))
  }
  return [hidden, toggle]
}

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
