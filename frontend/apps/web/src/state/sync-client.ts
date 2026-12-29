import { authedFetch } from '@beecount/api-client'

const POLL_INTERVAL_MS = 30_000

export interface SyncChangeEnvelope {
  change_id: number
  ledger_id: string
  entity_type: string
  entity_sync_id: string
  action: string
  payload: unknown
  updated_at: string
  updated_by_device_id?: string | null
}

export interface SyncPullResponse {
  changes: SyncChangeEnvelope[]
  server_cursor: number
  has_more: boolean
}

function cursorKey(userId: string): string {
  return `beecount.sync.cursor.${userId}`
}

export function loadCursor(userId: string): number {
  if (typeof window === 'undefined') return 0
  const raw = window.localStorage.getItem(cursorKey(userId))
  const parsed = raw ? Number.parseInt(raw, 10) : 0
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0
}

export function saveCursor(userId: string, cursor: number): void {
  if (typeof window === 'undefined') return
  if (!Number.isFinite(cursor) || cursor <= 0) return
  const current = loadCursor(userId)
  if (cursor <= current) return
  window.localStorage.setItem(cursorKey(userId), String(cursor))
}

export function clearCursor(userId: string): void {
  if (typeof window === 'undefined') return
  window.localStorage.removeItem(cursorKey(userId))
}

/**
 * Fetch all changes since the caller's last-known cursor, draining the
 * ``has_more`` flag so callers don't have to loop manually. Returns the
 * final server cursor (already persisted) and total change count.
 */
export async function drainPull(
  token: string,
  userId: string,
  deviceId: string | null,
  signal?: AbortSignal
): Promise<{ changes: SyncChangeEnvelope[]; cursor: number }> {
  let cursor = loadCursor(userId)
  const collected: SyncChangeEnvelope[] = []
  // Cap the drain loop so a misbehaving server can't spin us forever.
  for (let iteration = 0; iteration < 50; iteration += 1) {
    const params = new URLSearchParams()
    params.set('since', String(cursor))
    params.set('limit', '1000')
    if (deviceId) params.set('device_id', deviceId)
    const res = await authedFetch(`/sync/pull?${params.toString()}`, token, { signal })
    if (!res.ok) {
      // Non-OK stops the drain; callers decide how to surface.
      break
    }
    const body = (await res.json()) as SyncPullResponse
    if (Array.isArray(body.changes) && body.changes.length > 0) {
      collected.push(...body.changes)
    }
    if (typeof body.server_cursor === 'number' && body.server_cursor > cursor) {
      cursor = body.server_cursor
    }
    if (!body.has_more) break
  }
  // 续期会重建轮询。已停止的轮询不能推进游标，否则新轮询会漏掉尚未分发的变更。
  signal?.throwIfAborted()
  saveCursor(userId, cursor)
  return { changes: collected, cursor }
}

export interface PollerControls {
  stop: () => void
  /** Force an immediate drain; honors in-flight ticks via a single-flight lock. */
  tickNow: () => Promise<void>
}

/**
 * Background polling fallback. Runs every POLL_INTERVAL_MS while the tab is
 * visible and a token is set. When WebSocket delivery is alive, this layer
 * just no-ops past the server's since-filter; when WS is down, it catches up.
 */
export function startPoller(params: {
  token: string
  userId: string
  deviceId: string | null
  onChanges: (changes: SyncChangeEnvelope[]) => void
  pollLocal?: () => boolean
}): PollerControls {
  const controller = new AbortController()
  let inflight = false
  async function tick() {
    if (controller.signal.aborted || inflight) return
    if (typeof document !== 'undefined' && document.hidden) return
    if (params.pollLocal?.()) return
    inflight = true
    try {
      const { changes } = await drainPull(params.token, params.userId, params.deviceId, controller.signal)
      if (changes.length > 0 && !controller.signal.aborted) {
        params.onChanges(changes)
      }
    } catch (_) {
      // Swallow network errors — next tick will retry.
    } finally {
      inflight = false
    }
  }

  const interval = setInterval(tick, POLL_INTERVAL_MS)
  // Run once on start so a freshly-mounted page picks up anything missed.
  void tick()

  return {
    stop: () => {
      controller.abort()
      clearInterval(interval)
    },
    tickNow: () => tick()
  }
}
