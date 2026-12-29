import { useSyncExternalStore } from 'react'
import { useAuth } from '../context/AuthContext'

export { AmountVisibilityButton } from '@beecount/web-features'

// Screens and dialogs may be mounted together.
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
