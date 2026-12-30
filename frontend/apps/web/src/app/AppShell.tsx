import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Outlet, useLocation, useNavigate } from 'react-router-dom'

import {
  API_BASE,
  ApiError,
  fetchAdminUsers,
  fetchProfileMe,
  fetchReadLedgers,
  fetchWorkspaceCategories,
  type ProfileMe,
  type ReadLedger,
} from '@beecount/api-client'
import { usePrimaryColor } from '@beecount/ui'
import type { AppSection } from '@beecount/web-features'

import { PwaInstallBanner } from '../components/PwaInstallBanner'
import { PwaUpdateBanner } from '../components/PwaUpdateBanner'
import { MobileBottomNav } from '../components/MobileBottomNav'

// 全局弹窗不在首屏关键路径上,全部懒加载避免把 TransactionsPanel / CategoriesPanel /
// AI 弹窗等大块代码打进首屏主 bundle。
const AboutDialog = lazy(() =>
  import('../components/AboutDialog').then((m) => ({ default: m.AboutDialog }))
)
const LogsDialog = lazy(() =>
  import('../components/LogsDialog').then((m) => ({ default: m.LogsDialog }))
)
const GlobalAskDialog = lazy(() =>
  import('../components/cmdk-ai/GlobalAskDialog').then((m) => ({ default: m.GlobalAskDialog }))
)
const GlobalParseTxDialog = lazy(() =>
  import('../components/cmdk-ai/GlobalParseTxDialog').then((m) => ({ default: m.GlobalParseTxDialog }))
)
const GlobalEditDialogs = lazy(() =>
  import('../components/GlobalEditDialogs').then((m) => ({ default: m.GlobalEditDialogs }))
)
const GlobalSharedLedgerDialogs = lazy(() =>
  import('../components/GlobalSharedLedgerDialogs').then((m) => ({ default: m.GlobalSharedLedgerDialogs }))
)
const GlobalEntityDialogs = lazy(() =>
  import('../components/GlobalEntityDialogs').then((m) => ({ default: m.GlobalEntityDialogs }))
)
import { AttachmentPreviewProvider } from '../context/AttachmentPreviewContext'
import { AttachmentCacheProvider, useAttachmentCache } from '../context/AttachmentCacheContext'
import { AuthProvider } from '../context/AuthContext'
import { LedgersProvider } from '../context/LedgersContext'
import { SharedLedgerResourcesProvider } from '../context/SharedLedgerResourcesContext'
import { PageDataCacheProvider } from '../context/PageDataCacheContext'
import { SyncSocketProvider, useSyncEvent } from '../context/SyncSocketContext'
import { AppLayout } from '../layout/AppLayout'
import {
  makeCacheScope,
  readPersistedValue,
  writePersistedValue,
} from '../lib/persistentCache'
import { removeLocalLedger } from '../local/store'
import { resolveActiveLedger, startupDefaultLedger } from '../lib/navigationSync'
import { jwtUserId } from '../state/jwt'
import { parseRoute, routePath } from '../state/router'
import { AppHeader } from './AppHeader'

interface Props {
  token: string
  onLogout: () => void
}

/**
 * /app/* 所有路由的外壳 —— 阶段 3 的数据边界 + 布局边界。
 *
 * AppShell 负责:
 *   1. fetch profileMe + ledgers + 管理员探测
 *   2. 管理 activeLedgerId per-user localStorage 持久化
 *   3. 提供 AuthProvider + LedgersProvider
 *   4. 渲染 AppLayout + AppHeader + <Outlet /> + MobileBottomNav
 *   5. 挂 LogsDialog / AboutDialog(全局 dialog,任意 section 都能开)
 *
 * 各 section Page 只渲染 content,切换时 shell / header / dialog 不 unmount。
 */
export function AppShell({ token, onLogout }: Props) {
  const navigate = useNavigate()
  const location = useLocation()
  const { applyServerColor: applyServerPrimaryColor } = usePrimaryColor()

  const sessionUserId = useMemo(() => jwtUserId(token), [token])
  const cacheScope = useMemo(
    () => makeCacheScope(API_BASE, sessionUserId),
    [sessionUserId]
  )

  const [cacheGeneration, setCacheGeneration] = useState(0)
  const [ledgers, setLedgers] = useState<ReadLedger[]>(() => {
    const cached = readPersistedValue<ReadLedger[]>(cacheScope, 'shell:ledgers')
    return cached.hit && Array.isArray(cached.value) ? cached.value : []
  })
  const [profileMe, setProfileMe] = useState<ProfileMe | null>(() => {
    const cached = readPersistedValue<ProfileMe>(cacheScope, 'shell:profileMe')
    return cached.hit ? cached.value : null
  })
  const [isAdmin, setIsAdmin] = useState<boolean>(() => Boolean(profileMe?.is_admin))
  const [isAdminResolved, setIsAdminResolved] = useState<boolean>(
    () => typeof profileMe?.is_admin === 'boolean'
  )
  const [logsOpen, setLogsOpen] = useState(false)
  const [aboutOpen, setAboutOpen] = useState(false)

  useEffect(() => {
    if (profileMe) {
      applyIncomeColorScheme(profileMe.income_is_red ?? true)
    }
  }, [profileMe])

  const activeLedgerStorageKey = useMemo(
    () => `beecount.active-ledger.${sessionUserId || 'anon'}`,
    [sessionUserId]
  )
  const [previousLedger, setPreviousLedger] = useState(() => {
    try { return window.localStorage.getItem(activeLedgerStorageKey) || '' }
    catch { return '' }
  })
  // Default applies at launch. Keep explicit links and subsequent manual
  // selections independent of profile refreshes, even when requests race.
  const [requestedLedger, setActiveLedgerId] = useState(() => {
    const parsed = parseRoute(location.pathname)
    return new URLSearchParams(location.search).get('ledger') || (parsed.kind === 'app' ? parsed.ledgerId : '')
  })
  const [startupLedger, setStartupLedger] = useState(() => startupDefaultLedger(sessionUserId, profileMe?.appearance))
  const awaitingInitialProfile = useRef(true)
  const activeLedgerId = resolveActiveLedger(ledgers, requestedLedger, startupLedger, previousLedger)

  useEffect(() => {
    if (!activeLedgerId || previousLedger === activeLedgerId) return
    setPreviousLedger(activeLedgerId)
    try { window.localStorage.setItem(activeLedgerStorageKey, activeLedgerId) }
    catch { /* Private browsing or quota exceeded. */ }
  }, [activeLedgerId, previousLedger, activeLedgerStorageKey])

  const latestLedgers = useRef(ledgers)
  const ledgerRequest = useRef(0)
  const acceptLedgers = useCallback((rows: ReadLedger[]) => {
    ledgerRequest.current++
    latestLedgers.current = rows
    setLedgers(rows)
    writePersistedValue(cacheScope, 'shell:ledgers', rows.filter(l => l.is_member !== false))
  }, [cacheScope])

  const refreshLedgers = useCallback(async (removedId?: string) => {
    if (removedId) {
      // The mutation has already committed. A failed or delayed list request
      // must not bring the deleted ledger back or turn success into an error.
      const remaining = latestLedgers.current.filter(row => row.ledger_id !== removedId)
      acceptLedgers(remaining)
      window.dispatchEvent(new CustomEvent('beecount:ledger-removed', {
        detail: { userId: sessionUserId, ledgerId: removedId },
      }))
      if (activeLedgerId === removedId) setStartupLedger(startupDefaultLedger(sessionUserId))
      setActiveLedgerId(id => id === removedId ? '' : id)
      if (!remaining.length) {
        setPreviousLedger('')
        try { window.localStorage.removeItem(activeLedgerStorageKey) } catch { /* Private mode. */ }
      }
      await removeLocalLedger(sessionUserId, removedId)
      return
    }
    const request = ++ledgerRequest.current
    const rows = await fetchReadLedgers(token)
    if (request === ledgerRequest.current) acceptLedgers(rows)
  }, [token, sessionUserId, activeLedgerId, activeLedgerStorageKey, acceptLedgers])

  useEffect(() => {
    const clear = (event: Event) => {
      const rows = (event as CustomEvent<ReadLedger[]>).detail
      acceptLedgers(rows || [])
      setCacheGeneration(prev => prev + 1)
      if (!rows) void refreshLedgers().catch(() => {})
    }
    const accept = (event: Event) => acceptLedgers((event as CustomEvent<ReadLedger[]>).detail)
    window.addEventListener('beecount:local-ledgers', accept)
    window.addEventListener('beecount:local-clear', clear)
    return () => {
      window.removeEventListener('beecount:local-ledgers', accept)
      window.removeEventListener('beecount:local-clear', clear)
    }
  }, [refreshLedgers, acceptLedgers])

  const [profileLoaded, setProfileLoaded] = useState(false)
  const profileRequest = useRef(0)
  const refreshProfile = useCallback(async (updated?: ProfileMe) => {
    const request = ++profileRequest.current
    const row = updated ?? await fetchProfileMe(token)
    // A GET started before a successful PATCH must not restore the old layout.
    if (request !== profileRequest.current) return
    if (awaitingInitialProfile.current && row.user_id === sessionUserId) {
      awaitingInitialProfile.current = false
      setStartupLedger(startupDefaultLedger(sessionUserId, row.appearance))
    }
    setProfileMe(row)
    setProfileLoaded(true)
    if (typeof row.is_admin === 'boolean') {
      setIsAdmin(row.is_admin)
      setIsAdminResolved(true)
    }
    writePersistedValue(cacheScope, 'shell:profileMe', row)
    applyIncomeColorScheme(row.income_is_red ?? true)
    applyServerPrimaryColor(row.theme_primary_color)
  }, [token, cacheScope, sessionUserId, applyServerPrimaryColor])

  useEffect(() => {
    const resume = () => { void refreshProfile().catch(() => {}) }
    window.addEventListener('online', resume)
    return () => {
      profileRequest.current++
      window.removeEventListener('online', resume)
    }
  }, [refreshProfile])

  // 续期会触发 token 更新，HTTP 层已负责重试，避免初始化再发一轮相同请求。
  // 临时失败后保留在下次成功续期时重新加载的机会。
  const needsInitialLoad = useRef(true)
  useEffect(() => {
    needsInitialLoad.current = true
  }, [sessionUserId])

  useEffect(() => {
    if (!token || !needsInitialLoad.current) return
    needsInitialLoad.current = false
    void Promise.all([refreshLedgers(), refreshProfile()]).catch((err) => {
      if (!(err instanceof ApiError && (err.status === 401 || err.status === 403))) {
        needsInitialLoad.current = true
      }
      console.warn('[AppShell] initial load error', err)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token])

  // 兼容旧版未返回 profileMe.is_admin 的后端：仅在 profile 加载完成且仍未下发 is_admin 时回退探测。
  useEffect(() => {
    if (!token || !profileLoaded) return
    if (typeof profileMe?.is_admin === 'boolean') return
    let cancelled = false
    const run = async () => {
      try {
        await fetchAdminUsers(token, { limit: 1 })
        if (!cancelled) setIsAdmin(true)
      } catch (err) {
        if (cancelled) return
        if (err instanceof ApiError && (err.status === 403 || err.status === 401)) {
          setIsAdmin(false)
        } else {
          // eslint-disable-next-line no-console
          console.warn('[AppShell] admin probe error', err)
          return
        }
      }
      if (!cancelled) setIsAdminResolved(true)
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [token, profileLoaded, profileMe?.is_admin])

  useEffect(() => {
    if (!isAdminResolved) return
    if (!isAdmin && location.pathname.startsWith('/app/admin')) {
      navigate('/app/overview', { replace: true })
    }
  }, [isAdmin, isAdminResolved, location.pathname, navigate])

  const currentSection: AppSection = useMemo(() => {
    const parsed = parseRoute(location.pathname)
    return parsed.kind === 'app' ? parsed.section : 'transactions'
  }, [location.pathname])

  const handleSectionNavigate = useCallback(
    (section: AppSection) => {
      navigate(routePath({ kind: 'app', ledgerId: '', section }))
    },
    [navigate]
  )

  return (
    <AuthProvider
      token={token}
      profileMe={profileMe}
      sessionUserId={sessionUserId}
      isAdmin={isAdmin}
      isAdminResolved={isAdminResolved}
      refreshProfile={refreshProfile}
      logout={onLogout}
    >
      <LedgersProvider
        ledgers={ledgers}
        activeLedgerId={activeLedgerId}
        setActiveLedgerId={setActiveLedgerId}
        refreshLedgers={refreshLedgers}
      >
        <SyncSocketProvider>
        <PageDataCacheProvider key={cacheGeneration} scope={ledgers.some(l => l.ledger_id === activeLedgerId && l.is_member === false) ? '' : cacheScope}>
        <AttachmentCacheProvider>
        <AttachmentPreviewProvider>
        <SharedLedgerResourcesProvider>
        <CategoryIconPrefetcher token={token} />
        <AppShellSyncReactor
          refreshLedgers={refreshLedgers}
          refreshProfile={refreshProfile}
          applyServerPrimaryColor={applyServerPrimaryColor}
        />
          <AppLayout
            header={
              <AppHeader
                onOpenLogs={() => setLogsOpen(true)}
                onOpenAbout={() => setAboutOpen(true)}
              />
            }
          >
            <div className="space-y-4 pb-20 md:pb-0">
              <Outlet />
            </div>
            <MobileBottomNav
              activeSection={currentSection}
              onNavigate={handleSectionNavigate}
            />
          </AppLayout>
          <Suspense fallback={null}>
            {logsOpen ? <LogsDialog token={token} open={logsOpen} onOpenChange={setLogsOpen} /> : null}
            {aboutOpen ? <AboutDialog open={aboutOpen} onOpenChange={setAboutOpen} /> : null}
            <GlobalEntityDialogs />
            <GlobalEditDialogs />
            <GlobalAskDialog />
            <GlobalParseTxDialog />
            <GlobalSharedLedgerDialogs />
          </Suspense>
          <PwaUpdateBanner />
          <PwaInstallBanner />
        </SharedLedgerResourcesProvider>
        </AttachmentPreviewProvider>
        </AttachmentCacheProvider>
        </PageDataCacheProvider>
        </SyncSocketProvider>
      </LedgersProvider>
    </AuthProvider>
  )
}

function applyIncomeColorScheme(incomeIsRed: boolean) {
  if (typeof document === 'undefined') return
  document.documentElement.dataset.incomeColor = incomeIsRed ? 'red' : 'green'
}

/**
 * 在 AppShell 挂载时一次性预热所有分类自定义图标 — 拉一次 categories,
 * 把所有 cloud icon fileId 灌给 AttachmentCache,让任何后续 page(交易页 /
 * 分类页 / 预算页 / 概览页)进入时图标已经在内存里,**消除"晚出来"闪烁**。
 *
 * AttachmentCache.ensureLoadedMany 内部:
 *   - 去重:同一 fileId 只 fetch 一次
 *   - dedupe inflight:并发 N 个相同 fileId 只走 1 个网络请求
 *   - 已加载就立即 noop
 * 所以这里调一次 = 全局预热,跟 page 内重复调用零冲突。
 */
function CategoryIconPrefetcher({ token }: { token: string }) {
  const { ensureLoadedMany } = useAttachmentCache()
  useEffect(() => {
    if (!token) return
    let cancelled = false
    // 延后到首屏主数据渲染后的空闲期再预热自定义分类图标,避免抢占首屏 HTTP 并发连接。
    const start = () => {
      if (cancelled) return
      fetchWorkspaceCategories(token, { limit: 500 })
        .then((rows) => {
          if (cancelled) return
          const ids = rows
            .map((row) => (row.icon_cloud_file_id || '').trim())
            .filter((value) => value.length > 0)
          if (ids.length > 0) ensureLoadedMany(ids)
        })
        .catch(() => undefined)
    }
    const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback
    const cancelRic = (window as unknown as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback
    if (typeof ric === 'function') {
      const id = ric(start, { timeout: 1500 })
      return () => {
        cancelled = true
        cancelRic?.(id)
      }
    }
    const timer = window.setTimeout(start, 600)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [token, ensureLoadedMany])
  return null
}

/**
 * 订阅全局同步事件,给 Shell 层做响应:
 *   - `profile_change`:
 *       优先用 payload 里的字段(比 refetch 快)短路应用收支配色 + 主题色
 *       然后 refreshProfile() 拿完整最新 profileMe。
 *   - `sync_change` / `backup_restore` / `sync_change_batch`:
 *       任何数据改动都可能牵扯到 ledgers 列表(新建/删除/重命名),refreshLedgers。
 *       各 Page 自己订阅这几类事件来 refresh 自己的列表。
 *
 * 这个组件放在 SyncSocketProvider + AuthProvider 内部才能拿到 context,所以
 * 独立抽出来 —— 父组件体里调 hooks 不方便穿过 Provider 边界。
 */
function AppShellSyncReactor({
  refreshLedgers,
  refreshProfile,
  applyServerPrimaryColor,
}: {
  refreshLedgers: () => Promise<void>
  refreshProfile: () => Promise<void>
  applyServerPrimaryColor: (color: string | null | undefined) => void
}) {
  useSyncEvent('profile_change', (payload) => {
    const p = payload as {
      income_is_red?: boolean | null
      theme_primary_color?: string | null
    }
    if (typeof p.income_is_red === 'boolean') {
      applyIncomeColorScheme(p.income_is_red)
    }
    if (p.theme_primary_color) {
      applyServerPrimaryColor(p.theme_primary_color)
    }
    void refreshProfile()
  })

  useSyncEvent('sync_change', () => {
    void refreshLedgers().catch(() => {})
  })
  useSyncEvent('backup_restore', () => {
    void refreshLedgers().catch(() => {})
  })
  useSyncEvent('sync_change_batch', () => {
    void refreshLedgers().catch(() => {})
  })
  // §7 共享账本:member_change(joined/role_changed/removed)可能改动用户的
  // 可见 ledger 集合(被加入新共享账本 / 被踢)。刷一次列表让 sidebar 立即
  // 反映。SharedLedgerResources cache 单独由 SharedLedgerResourcesProvider
  // 监听同一事件做 per-ledger invalidate。
  useSyncEvent('member_change', () => {
    void refreshLedgers().catch(() => {})
  })

  return null
}
