import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { Outlet, useLocation } from 'react-router-dom'
import { ApiError, fetchRecurringRules, type RecurringRuleList } from '@beecount/api-client'
import { useT, useToast } from '@beecount/ui'
import { localizeError } from '../i18n/errors'
import { noticeId, noticesFor, type RecurringNotice } from '../lib/recurringNotices'
import { useAuth } from './AuthContext'
import { useLedgers } from './LedgersContext'
import { useSyncRefresh } from './SyncSocketContext'

type Snapshot = { scope: string; list?: RecurringRuleList; error?: string }
type Context = {
  list?: RecurringRuleList
  error?: string
  notices: RecurringNotice[]
  refresh: () => Promise<void>
}
const RecurringContext = createContext<Context | null>(null)

export function useRecurringRules() {
  const context = useContext(RecurringContext)
  if (!context) throw new Error('Missing recurring rules provider')
  return context
}

// One stream for the active ledger. Stay mounted across sections so reminders
// can arrive on other screens without resetting page forms or fetching twice.
export function RecurringLayout() {
  const { sessionUserId, token } = useAuth()
  const ledger = useLedgers().currentLedger?.ledger_id
  const scope = JSON.stringify([sessionUserId, ledger])
  const [snapshot, setSnapshot] = useState<Snapshot>()
  const request = useRef<AbortController>()
  const activeScope = useRef(scope)
  const t = useT()
  const toast = useToast()
  const { pathname } = useLocation()
  const detail = pathname === '/app/recurring'
  const list = snapshot?.scope === scope ? snapshot.list : undefined
  const error = snapshot?.scope === scope ? snapshot.error : undefined
  const notices = useMemo(() => noticesFor(list), [list])
  const refresh = useCallback(async () => {
    // A pending write can settle after a ledger switch. Its refresh must not
    // cancel the new ledger's request or replace the new snapshot.
    if (!ledger || !token || activeScope.current !== scope) return
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    try {
      const response = await fetchRecurringRules(token, ledger, controller.signal)
      if (!controller.signal.aborted) setSnapshot({ scope, list: response })
    } catch (e) {
      if (controller.signal.aborted) return
      const lostAccess = e instanceof ApiError && [401, 403, 404].includes(e.status)
      setSnapshot(prev => ({
        scope, list: !lostAccess && prev?.scope === scope ? prev.list : undefined,
        error: localizeError(e, t),
      }))
    }
  }, [ledger, scope, token, t])

  useEffect(() => {
    activeScope.current = scope
    if (!ledger) return
    function update() { if (!document.hidden) void refresh() }
    update()
    const timer = window.setInterval(update, detail ? 15000 : 60000)
    window.addEventListener('focus', update)
    document.addEventListener('visibilitychange', update)
    return () => {
      activeScope.current = ''
      request.current?.abort()
      window.clearInterval(timer)
      window.removeEventListener('focus', update)
      document.removeEventListener('visibilitychange', update)
    }
  }, [scope, ledger, detail, refresh])
  useSyncRefresh(() => { if (!document.hidden) void refresh() })

  const seen = useRef(new Set<string>())
  const lastToast = useRef<string>()
  useEffect(() => () => {
    if (lastToast.current) toast.dismiss(lastToast.current)
  }, [scope, toast])
  useEffect(() => {
    const fresh = notices.filter(item => !seen.current.has(scope + noticeId(item)))
    if (!fresh.length) return
    for (const item of fresh) seen.current.add(scope + noticeId(item))
    const first = fresh[0]
    const label = t('recurring.notice.' + first.kind)
    const title = t('nav.recurring') + (fresh.length === 1 ? ' · ' + label : '')
    if (lastToast.current) toast.dismiss(lastToast.current)
    lastToast.current = toast.info(
      fresh.length > 1 ? t('recurring.noticeCount', { count: fresh.length }) : first.row.data.rule.name, title,
    )
  }, [scope, notices, t, toast])

  return <RecurringContext.Provider value={{ list, error, notices, refresh }}><Outlet /></RecurringContext.Provider>
}
