import { useState } from 'react'
import { BookmarkPlus, X } from 'lucide-react'
import { Button, Input, useT } from '@beecount/ui'

type Saved = { name: string; query: string }

function read(key: string): Saved[] {
  try {
    const rows = JSON.parse(localStorage.getItem(key) || '[]')
    if (Array.isArray(rows)) return rows.filter(x => typeof x?.name === 'string' && typeof x.query === 'string')
  } catch { /* A disabled storage backend shouldn't block browsing. */ }
  return []
}

export function SavedFilters({ storageKey, query, onApply, ready }: {
  storageKey: string; query: string; ready: boolean; onApply: (raw: string) => void
}) {
  const t = useT()
  const [saved, setSaved] = useState(() => read(storageKey))
  const [name, setName] = useState('')
  const [open, setOpen] = useState(false)
  const [error, setError] = useState(false)
  const commit = (items: Saved[]) => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(items))
      setSaved(items)
      setError(false)
      setName('')
      setOpen(false)
    } catch { setError(true) }
  }
  return <div className="flex flex-wrap items-center gap-1.5">
    {saved.map(item => <span className="inline-flex items-center rounded-full border text-xs" key={item.name}>
      <button className="max-w-44 truncate py-1 pl-3" type="button" disabled={!ready}
        onClick={() => onApply(item.query)}>{item.name}</button>
      <button className="px-2 py-1 text-muted-foreground" type="button" aria-label={t('common.remove') + ' ' + item.name}
        onClick={() => commit(saved.filter(x => x !== item))}><X size={13} /></button>
    </span>)}
    {open ? <form className="flex items-center gap-1" onSubmit={event => {
      event.preventDefault()
      if (ready && name.trim() && !saved.some(x => x.name === name.trim())) {
        commit([...saved, { name: name.trim(), query }])
      }
    }}>
      <Input className="h-8 w-36 text-xs" autoFocus maxLength={40} placeholder={t('txViews.name')}
        aria-label={t('txViews.name')} value={name} onChange={e => setName(e.target.value)} />
      <Button size="sm" type="submit" disabled={!ready || !name.trim() || saved.some(x => x.name === name.trim())}>{t('common.save')}</Button>
      <Button size="sm" type="button" variant="ghost" onClick={() => setOpen(false)}>{t('common.cancel')}</Button>
    </form> : <Button type="button" size="sm" variant="ghost" className="h-7 gap-1 text-xs" disabled={!ready}
      onClick={() => setOpen(true)}><BookmarkPlus size={14} />{t('txViews.save')}</Button>}
    {error && <span role="alert" className="text-xs text-destructive">{t('notice.failed')}</span>}
  </div>
}
