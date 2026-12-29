import { useCallback, useEffect, useRef, useState } from 'react'
import { patchProfileMe, type NavigationPatch } from '@beecount/api-client'
import { useToast, useT } from '@beecount/ui'
import { useAuth } from '../context/AuthContext'
import { NavigationSync } from '../lib/navigationSync'

// AppLayout keys this provider by sessionUserId. An old session cannot
// finish an outstanding request into a different user's local cache.
export function useNavigationSync(uid: string | null) {
  const { token, profileMe, refreshProfile } = useAuth()
  const toast = useToast()
  const t = useT()
  const [sync] = useState(() => new NavigationSync(uid))
  const [view, setView] = useState(() => sync.view)
  const flush = useRef<() => void>(() => {})
  const warn = useRef(() => {})
  warn.current = () => toast.warning(t('navigation.pending'))

  useEffect(() => {
    if (!uid || !token) return
    let alive = true
    let sending = false
    let unsupported = false
    let retry: number | undefined
    let delay = 5000

    async function drain() {
      if (!alive || sending || unsupported || !sync.next()) return
      sending = true
      window.clearTimeout(retry)
      try {
        for (let next = sync.next(); next && alive; next = sync.next()) {
          const updated = await patchProfileMe(token, next)
          if (!alive) return
          if (updated.user_id !== uid || !sync.acknowledge(next, updated.appearance)) {
            // The server does not yet know these fields. Retry on the next
            // online/foreground transition, without a continuous PATCH loop.
            unsupported = true
            warn.current()
            return
          }
          sync.persist()
          setView(sync.view)
          void refreshProfile(updated)
          delay = 5000
        }
      } catch {
        if (!alive) return
        if (delay === 5000) warn.current()
        retry = window.setTimeout(drain, delay)
        delay = Math.min(delay * 2, 120000)
      } finally {
        sending = false
      }
    }
    function resume() {
      unsupported = false
      void drain()
      void refreshProfile().catch(() => {})
    }
    function reload(e: StorageEvent) {
      if (e.key !== sync.pendingKey && e.key !== null) return
      sync.loadPending()
      setView(sync.view)
      if (!e.newValue) void refreshProfile().catch(() => {})
    }
    flush.current = drain
    window.addEventListener('storage', reload)
    window.addEventListener('online', resume)
    window.addEventListener('focus', resume)
    void drain()
    return () => {
      alive = false
      window.clearTimeout(retry)
      window.removeEventListener('storage', reload)
      window.removeEventListener('online', resume)
      window.removeEventListener('focus', resume)
    }
  }, [sync, token, uid, refreshProfile])

  useEffect(() => {
    if (!uid || profileMe?.user_id !== uid) return
    sync.receive(profileMe.appearance)
    sync.persist()
    setView(sync.view)
    flush.current()
  }, [sync, uid, profileMe])

  const edit = useCallback((change: NavigationPatch) => {
    sync.edit(change)
    if (!sync.persist()) toast.warning(t('navigation.sessionOnly'))
    setView(sync.view)
    flush.current()
  }, [sync, t, toast])
  return { ...view, edit }
}
