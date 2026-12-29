import { useEffect, useState } from 'react'
import type { AmountOrder } from '@beecount/web-features'

const desktop = '(min-width: 1024px) and (pointer: fine)'
type Preference = 'list' | 'table' | 'dense'

export function readTransactionView(key: string): Preference {
  try {
    const value = localStorage.getItem(key)
    if (value === 'list' || value === 'dense') return value
  } catch { /* Private browsing may disable storage. */ }
  return 'table'
}

/** A narrow window temporarily uses the list without replacing the desktop preference. */
export function useTransactionView(userId: string, ledgerId?: string) {
  const key = 'beecount:web:transactionView:' + userId
  const [preference, setPreference] = useState(() => readTransactionView(key))
  const [wide, setWide] = useState(() => typeof matchMedia !== 'undefined' && matchMedia(desktop).matches)
  const [order, setOrder] = useState<AmountOrder>('none')
  useEffect(() => {
    if (typeof matchMedia === 'undefined') return
    const media = matchMedia(desktop)
    const update = () => setWide(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  useEffect(() => { setPreference(readTransactionView(key)) }, [key])
  const available = wide && !!ledgerId
  const table = available && preference !== 'list'
  useEffect(() => setOrder('none'), [key, ledgerId, table])

  function setView(value: Preference) {
    setPreference(value)
    try { localStorage.setItem(key, value) } catch { /* This page only. */ }
  }
  return {
    available, table, order, dense: preference === 'dense',
    toggleDensity: () => setView(preference === 'dense' ? 'table' : 'dense'),
    toggleTable: () => setView(table ? 'list' : 'table'),
    toggleOrder: () => setOrder(value => value === 'none' ? 'descending' : value === 'descending' ? 'ascending' : 'none'),
  }
}
