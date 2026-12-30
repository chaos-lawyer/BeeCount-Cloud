import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useMemo,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react'

import { readPersistedValue, writePersistedValue } from '../lib/persistentCache'

const pendingPersistWrites = new Map<string, { scope: string; key: string; value: unknown }>()
let persistFlushScheduled = false

function schedulePersistWrite(scope: string, key: string, value: unknown): void {
  if (!scope) return
  pendingPersistWrites.set(`${scope}:${key}`, { scope, key, value })
  if (persistFlushScheduled) return
  persistFlushScheduled = true
  const flush = () => {
    persistFlushScheduled = false
    const entries = Array.from(pendingPersistWrites.values())
    pendingPersistWrites.clear()
    for (const item of entries) {
      writePersistedValue(item.scope, item.key, item.value)
    }
  }
  const ric =
    typeof window !== 'undefined'
      ? (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number })
          .requestIdleCallback
      : undefined
  if (typeof ric === 'function') {
    ric(flush, { timeout: 1000 })
  } else {
    setTimeout(flush, 0)
  }
}

/**
 * Page 级两级数据缓存（内存 L1 + localStorage L2）—— 消除切 section 与刷新页面的空态闪烁。
 *
 * 问题:
 *   1. 切路由会 unmount 旧 Page、mount 新 Page，useState 初值空导致闪烁。
 *   2. 刷新浏览器会清空纯内存 Map，必须等后台接口返回才能显示数据。
 *
 * 方案:
 *   AppShell 层挂一个按 (API_BASE, userId) 隔离的缓存上下文。每个 Page 把主要数据
 *   state 走 usePageCache(key, initial) —— 首帧优先命中内存 Map，未命中则同步从
 *   localStorage 恢复上次快照（0 帧延迟），随后由各 Page 的 mount-refetch 与
 *   useSyncRefresh 在后台静默拉取最新值并写回 L1+L2。
 *
 * 登出 / 切用户:
 *   scope 变化会重建内存 Map；登出时 App.tsx 会调用 clearPersistedUserCache(userId)
 *   清理该用户的 localStorage 缓存，避免多账号串数据。
 */
interface PageDataCacheStore {
  map: Map<string, unknown>
  scope: string
}

const PageDataCacheContext = createContext<PageDataCacheStore | null>(null)

export function PageDataCacheProvider({
  scope = '',
  children,
}: {
  scope?: string
  children: ReactNode
}) {
  const store = useMemo<PageDataCacheStore>(
    () => ({ map: new Map(), scope }),
    [scope]
  )
  useLayoutEffect(() => () => {
    for (const [key, item] of pendingPersistWrites) {
      if (item.scope === scope) pendingPersistWrites.delete(key)
    }
  }, [scope])
  return (
    <PageDataCacheContext.Provider value={store}>
      {children}
    </PageDataCacheContext.Provider>
  )
}

/**
 * 跟 useState 同签名,但 key 相同时会复用 cache（L1 内存 / L2 localStorage）里的上次值作为初值。
 *
 * ```tsx
 * const [accounts, setAccounts] = usePageCache<Account[]>('accounts:rows', [])
 * ```
 *
 * 关键点:
 *   - 只在 mount 的首次 render 读 cache(`useState` 初始化 lazy 函数),之后
 *     一切 setState 都走本地 React state,额外同步写回 L1 + L2
 *   - key 应该带上决定数据分桶的维度(activeLedgerId / userId / filter 等),
 *     不同桶不该混用。例如 budgets 应当用 `budgets:${activeLedgerId}:rows`
 */
export function usePageCache<T>(
  key: string,
  initial: T | (() => T)
): [T, Dispatch<SetStateAction<T>>] {
  const store = useContext(PageDataCacheContext)
  const read = () => {
    if (store) {
      if (store.map.has(key)) {
        return store.map.get(key) as T
      }
      if (store.scope) {
        const persisted = readPersistedValue<T>(store.scope, key)
        if (persisted.hit) {
          store.map.set(key, persisted.value)
          return persisted.value
        }
      }
    }
    return typeof initial === 'function' ? (initial as () => T)() : initial
  }
  // 在切账本的首帧切换数据。迟到的异步回调不能把旧账本写进新桶。
  const [bucket, setBucket] = useState(() => ({ store, key, value: read() }))
  if (bucket.store !== store || bucket.key !== key) setBucket({ store, key, value: read() })

  const set: Dispatch<SetStateAction<T>> = useCallback(
    (next) => {
      setBucket((prev) => {
        if (prev.key !== key || prev.store !== store) return prev
        const value =
          typeof next === 'function' ? (next as (p: T) => T)(prev.value) : next
        if (store) {
          store.map.set(key, value)
          if (store.scope) {
            schedulePersistWrite(store.scope, key, value)
          }
        }
        return { store, key, value }
      })
    },
    [store, key]
  )

  return [bucket.value, set]
}
