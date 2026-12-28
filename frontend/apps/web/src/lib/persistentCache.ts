/**
 * 基于 localStorage 的轻量持久化缓存（Stale-While-Revalidate 首屏秒开层）。
 *
 * 设计目标：
 *   1. 同步读写：供 React useState lazy initializer 首帧同步读取，刷新页面 0 帧空态闪烁。
 *   2. 严格按 (API_BASE, userId) 隔离：多账号/切环境不串数据；登出时按 userId 一键清理。
 *   3. 防爆配额：单条超限（>512KB）跳过落盘（仅保留内存 L1）；触发 QuotaExceededError 时
 *      按写入时间自动淘汰最旧缓存后重试，永不抛异常影响主流程。
 *   4. 版本化 + TTL：结构变更时升级 CACHE_PREFIX 版本号即可自动失效；超过 7 天的陈旧缓存不复用。
 */

const CACHE_PREFIX = 'beecount:web:pageCache:v1:'
const MAX_ENTRY_CHARS = 512 * 1024
const DEFAULT_TTL_MS = 7 * 24 * 60 * 60 * 1000

interface StoredEnvelope {
  t: number
  v: unknown
}

export function makeCacheScope(apiBase: string, userId: string): string {
  const uid = (userId || '').trim()
  if (!uid) return ''
  const base = (apiBase || 'same-origin').trim()
  return `${encodeURIComponent(base)}:${encodeURIComponent(uid)}`
}

function fullKey(scope: string, key: string): string {
  return `${CACHE_PREFIX}${scope}:${key}`
}

function getStorage(): Storage | null {
  if (typeof window === 'undefined') return null
  try {
    return window.localStorage
  } catch {
    return null
  }
}

export function readPersistedValue<T>(
  scope: string,
  key: string,
  ttlMs: number = DEFAULT_TTL_MS,
): { hit: true; value: T } | { hit: false } {
  if (!scope) return { hit: false }
  const storage = getStorage()
  if (!storage) return { hit: false }
  const sk = fullKey(scope, key)
  try {
    const raw = storage.getItem(sk)
    if (!raw) return { hit: false }
    const parsed = JSON.parse(raw) as Partial<StoredEnvelope>
    if (typeof parsed !== 'object' || parsed === null || typeof parsed.t !== 'number' || !('v' in parsed)) {
      storage.removeItem(sk)
      return { hit: false }
    }
    if (ttlMs > 0 && Date.now() - parsed.t > ttlMs) {
      storage.removeItem(sk)
      return { hit: false }
    }
    return { hit: true, value: parsed.v as T }
  } catch {
    try {
      storage.removeItem(sk)
    } catch {
      // ignore
    }
    return { hit: false }
  }
}

function evictOldestEntries(storage: Storage, targetBytesToFree: number, keepKey?: string): boolean {
  const entries: Array<{ key: string; t: number; len: number }> = []
  try {
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i)
      if (!k || !k.startsWith(CACHE_PREFIX) || k === keepKey) continue
      const raw = storage.getItem(k) || ''
      let t = 0
      try {
        const parsed = JSON.parse(raw) as Partial<StoredEnvelope>
        if (typeof parsed?.t === 'number') t = parsed.t
      } catch {
        t = 0
      }
      entries.push({ key: k, t, len: raw.length })
    }
  } catch {
    return false
  }
  if (entries.length === 0) return false
  entries.sort((a, b) => a.t - b.t)
  let freed = 0
  let removed = false
  for (const item of entries) {
    try {
      storage.removeItem(item.key)
      removed = true
      freed += item.len
      if (freed >= targetBytesToFree) break
    } catch {
      break
    }
  }
  return removed
}

export function writePersistedValue(scope: string, key: string, value: unknown): void {
  if (!scope) return
  const storage = getStorage()
  if (!storage) return
  const sk = fullKey(scope, key)
  let serialized: string
  try {
    const envelope: StoredEnvelope = { t: Date.now(), v: value }
    serialized = JSON.stringify(envelope)
  } catch {
    // 不可序列化对象（循环引用等）跳过落盘，保留内存缓存即可
    return
  }
  if (serialized.length > MAX_ENTRY_CHARS) {
    // 体积过大，移除旧落盘避免陈旧数据残留
    try {
      storage.removeItem(sk)
    } catch {
      // ignore
    }
    return
  }
  try {
    storage.setItem(sk, serialized)
  } catch {
    // 可能是 QuotaExceededError：按 LRU 淘汰旧缓存后重试一次
    const evicted = evictOldestEntries(storage, Math.max(serialized.length * 2, 128 * 1024), sk)
    if (!evicted) return
    try {
      storage.setItem(sk, serialized)
    } catch {
      // 仍然写不进（例如隐私模式/配额极小）→ 静默退化为纯内存缓存
    }
  }
}

export function clearPersistedUserCache(userId: string): void {
  const uid = (userId || '').trim()
  if (!uid) return
  const storage = getStorage()
  if (!storage) return
  const encodedUidToken = `:${encodeURIComponent(uid)}:`
  const doomed: string[] = []
  try {
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i)
      if (k && k.startsWith(CACHE_PREFIX) && k.includes(encodedUidToken)) {
        doomed.push(k)
      }
    }
    for (const k of doomed) {
      storage.removeItem(k)
    }
  } catch {
    // ignore
  }
}
