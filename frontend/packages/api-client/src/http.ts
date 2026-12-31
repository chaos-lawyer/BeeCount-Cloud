import type { TxPayload, WriteCommitMeta } from './types'
import { ApiError, extractApiError } from './errors'

export const API_BASE = (import.meta as any).env?.VITE_API_BASE_URL || '/api/v1'

function resolveApiBaseUrl(): string | null {
  const normalized = `${API_BASE || ''}`.trim()
  if (!normalized) return null
  try {
    return new URL(normalized).toString()
  } catch (_) {
    if (typeof window === 'undefined') return null
    try {
      return new URL(normalized, window.location.origin).toString()
    } catch (_) {
      return null
    }
  }
}

export function resolveApiUrl(value?: string | null): string | null {
  const normalized = `${value || ''}`.trim()
  if (!normalized) return null
  try {
    return new URL(normalized).toString()
  } catch (_) {
    const base = resolveApiBaseUrl()
    if (!base) return normalized
    try {
      return new URL(normalized, base).toString()
    } catch (_) {
      return normalized
    }
  }
}

export type TransactionBody = Partial<TxPayload> & { base_change_id: number; expected_revision?: number }
export interface LocalData {
  read(path: string, fallback: () => Promise<unknown>, signal?: AbortSignal): Promise<unknown>
  transaction(ledgerId: string, txId: string | null, method: 'POST' | 'PATCH' | 'DELETE', body: TransactionBody): Promise<WriteCommitMeta>
  changed(): void
}

type HttpSession = {
  local?: LocalData
  deviceId: string | null
  accessToken?: string
  previousToken?: string
  refreshToken: () => Promise<string>
  onTokenRefreshed?: (token: string) => void
  onLogout?: ((reason?: 'device_revoked') => void) | null
  inFlight?: Promise<string>
}

let session: HttpSession | undefined

/** 每次登录建立独立的续期状态。切页和令牌轮换不应重置它。 */
export function configureHttp(opts: {
  local?: LocalData
  accessToken?: string
  refreshToken?: HttpSession['refreshToken'] | null
  onTokenRefreshed?: HttpSession['onTokenRefreshed']
  onLogout?: HttpSession['onLogout']
}): void {
  session = opts.refreshToken ? { ...opts, deviceId: currentDeviceId(), refreshToken: opts.refreshToken } : undefined
}

export function localDataFor(token: string) {
  return session && (session.accessToken === token || session.previousToken === token)
    ? session.local : undefined
}

async function parseResponse<T>(res: Response): Promise<T> {
  if (!res.ok) {
    throw await extractApiError(res)
  }
  // 204 No Content 或 Content-Length: 0 的响应 (DELETE 撤销/删除 PAT 这种)
  // 没有 body,直接 `res.json()` 会抛 `Unexpected end of JSON input`。返
  // `undefined as T` —— 调用方签名是 `Promise<void>` 时 OK,期望 JSON
  // 的调用方本来就不会发出 204 请求。
  if (res.status === 204 || res.headers.get('content-length') === '0') {
    return undefined as T
  }
  return res.json()
}

/**
 * 公开 GET(无 Authorization header),目前用于 /version 这种不敏感且
 * 未登录也应该能打到的端点。
 */
export async function publicGet<T>(path: string): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    method: 'GET',
    headers: { 'Content-Type': 'application/json' }
  })
  return parseResponse<T>(res)
}

export type BeeCountCloudVersion = {
  name: string
  version: string
  min_app_version?: string | null
  recommended_app_version?: string | null
}

export async function fetchCloudVersion(): Promise<BeeCountCloudVersion> {
  return publicGet<BeeCountCloudVersion>('/version')
}

/** 取当前浏览器 localStorage 存的 device_id(login 时落盘)。服务端鉴权中间件
 *  根据这个 header bump Device.last_seen_at,让"设备页最近活跃时间"真实反映
 *  web 操作而非"上次登录时间"。延迟 require 防止 auth.ts / http.ts 循环依赖。*/
function currentDeviceId(): string | null {
  if (typeof window === 'undefined') return null
  try {
    // 跟 auth.ts 的 DEVICE_ID_KEY 同名同义,复制避免循环 import
    return window.localStorage.getItem(`beecount.web.device_id.${API_BASE}`)
  } catch {
    return null
  }
}

function authHeaders(token: string): Record<string, string> {
  const out: Record<string, string> = {
    Authorization: `Bearer ${token}`
  }
  const deviceId = currentDeviceId()
  if (deviceId) out['X-Device-ID'] = deviceId
  return out
}

function endSession(auth: HttpSession, reason?: 'device_revoked') {
  // 另一标签页可能已用同一账号登录到新设备，旧响应不能清除新凭据。
  if (auth !== session || auth.deviceId !== currentDeviceId()) return
  session = undefined
  auth.onLogout?.(reason)
}

/** 只接受当前连接所用令牌的撤销通知。 */
export function handleSocketRevocation(token: string) {
  if (session?.accessToken === token) endSession(session, 'device_revoked')
}

function isDeviceRevoked(error: ApiError) {
  return error.status === 401 && (error.code === 'DEVICE_REVOKED' || error.message === 'device_revoked')
}

async function unauthorized(auth: HttpSession, response: Response) {
  const error = await extractApiError(response)
  if (isDeviceRevoked(error)) {
    endSession(auth, 'device_revoked')
    throw error
  }
  return error
}

async function doRefresh(auth: HttpSession, expired: string): Promise<string> {
  if (auth.deviceId !== currentDeviceId()) throw new DOMException('Session changed', 'AbortError')
  let fresh: string
  try {
    fresh = await auth.refreshToken()
  } catch (err) {
    // 只有续期接口明确拒绝凭据（含本地缺失）才能结束本次登录。
    // 在共享 Promise 内处理，多个等待者只触发一次退出。
    if (err instanceof ApiError && (err.status === 401 || err.status === 403)) {
      endSession(auth, isDeviceRevoked(err) ? 'device_revoked' : undefined)
    }
    throw err
  }
  if (session !== auth) throw new DOMException('Session changed', 'AbortError')
  // 旧版会话可能首次续期才获得设备 ID。
  auth.deviceId ??= currentDeviceId()
  auth.previousToken = expired
  auth.accessToken = fresh
  auth.onTokenRefreshed?.(fresh)
  return fresh
}

function waitForRefresh(auth: HttpSession, token: string, signal?: AbortSignal): Promise<string> {
  if (!auth.inFlight) {
    auth.inFlight = doRefresh(auth, token).finally(() => {
      auth.inFlight = undefined
    })
  }
  if (!signal) return auth.inFlight

  // 及时结束被取消的等待者，但让共享续期继续完成令牌轮换。
  const refresh = auth.inFlight
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
    refresh.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

type RequestOptions = {
  method?: string
  headers?: Record<string, string>
  body?: string | FormData
  signal?: AbortSignal
  cache?: RequestCache
}

/** 只重放一次。请求体须可复用，下载和 SSE 的响应体由调用方读取。 */
export async function authedFetch(path: string, token: string, options: RequestOptions = {}): Promise<Response> {
  const auth = session
  const makeRequest = async (accessToken: string) => {
    const response = await fetch(`${API_BASE}${path}`, {
      ...options,
      headers: { ...options.headers, ...authHeaders(accessToken) },
    })
    if (response.ok && auth === session && options.method && options.method !== 'GET'
      && /^\/(write|ledgers|import|recurring)\//.test(path)
      && !options.headers?.['Idempotency-Key']?.startsWith('web-tx:')) {
      localDataFor(accessToken)?.changed()
    }
    return response
  }
  // 异步回调可能仍持有上一枚令牌。仅使用本次登录已知的令牌重放。
  const sent = auth?.previousToken === token && auth.accessToken ? auth.accessToken : token
  const belongsToSession = !auth?.accessToken || sent === auth.accessToken
  const res = await makeRequest(sent)
  if (res.status !== 401 || !auth || !belongsToSession || auth !== session) return res

  const error = await unauthorized(auth, res)
  options.signal?.throwIfAborted()
  // 服务端对过期的访问令牌返回 AUTH_INVALID_TOKEN。兼容没有错误码的 401，
  // 设备无效、二次密码校验失败和权限不足等业务错误直接交给调用方。
  if (auth !== session || (error.code && error.code !== 'AUTH_INVALID_TOKEN')) throw error
  // 旧请求的 401 可能比续期成功更晚到达，此时直接复用已换回的令牌。
  const fresh = auth.accessToken && auth.accessToken !== sent
    ? auth.accessToken
    : await waitForRefresh(auth, sent, options.signal)
  options.signal?.throwIfAborted()
  if (auth !== session) throw new DOMException('Session changed', 'AbortError')
  const retry = await makeRequest(fresh)
  if (retry.status === 401) throw await unauthorized(auth, retry)
  return retry
}

export async function authedGet<T>(
  path: string,
  token: string,
  signal?: AbortSignal,
  cacheMode: RequestCache = 'no-store'
): Promise<T> {
  // 默认 no-store 保护敏感接口;带强一致 ETag 的只读聚合端点可显式传 'no-cache' 启用 304。
  const network = async () => parseResponse<T>(await authedFetch(path, token, { signal, cache: cacheMode }))
  const local = localDataFor(token)
  return local ? local.read(path, network, signal) as Promise<T> : network()
}

export async function authedPost<T>(
  path: string,
  token: string,
  body?: unknown,
  idempotencyKey?: string,
  signal?: AbortSignal
): Promise<T> {
  const headers: Record<string, string> = {}
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey
  const res = await authedFetch(path, token, { method: 'POST', headers, signal, body: JSON.stringify(body) })
  return parseResponse<T>(res)
}

export async function authedPatch<T>(path: string, token: string, body: unknown, idempotencyKey?: string): Promise<T> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey
  const res = await authedFetch(path, token, {
    method: 'PATCH', headers, body: JSON.stringify(body),
  })
  return parseResponse<T>(res)
}

export async function authedPostForm<T>(path: string, token: string, body: FormData, signal?: AbortSignal): Promise<T> {
  // Let the browser set the multipart boundary, including on a refreshed token.
  const res = await authedFetch(path, token, { method: 'POST', body, signal })
  return parseResponse<T>(res)
}

export async function authedPut<T>(path: string, token: string, body: unknown, signal?: AbortSignal): Promise<T> {
  const res = await authedFetch(path, token, {
    method: 'PUT', signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  return parseResponse<T>(res)
}

export async function authedDelete<T>(path: string, token: string, body?: unknown): Promise<T> {
  const res = await authedFetch(path, token, {
    method: 'DELETE',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  return parseResponse<T>(res)
}
