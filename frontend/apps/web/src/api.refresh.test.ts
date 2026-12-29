import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  API_BASE, authedGet, authedPost, clearStoredSession, configureHttp,
  downloadAttachment, getStoredRefreshToken, refreshAuth, streamAsk, uploadProfileAvatar,
} from '@beecount/api-client'

const refreshKey = `beecount.refresh_token.${API_BASE}`
const storage = new Map<string, string>()
const logout = vi.fn(clearStoredSession)
const request = vi.fn<typeof fetch>()
const expired = () => Response.json({ error: { code: 'AUTH_INVALID_TOKEN', message: 'Invalid token' } }, { status: 401 })
const renewed = () => Response.json({ access_token: 'fresh', refresh_token: 'rotated' })
const ok = () => Response.json({ ok: true })

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

beforeEach(() => {
  storage.clear()
  storage.set(refreshKey, 'refresh')
  vi.stubGlobal('window', { localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  } })
  vi.stubGlobal('fetch', request.mockReset())
  configureHttp({ accessToken: 'old', refreshToken: refreshAuth, onLogout: logout.mockClear() })
})

afterEach(() => {
  configureHttp({})
  vi.unstubAllGlobals()
})

describe('Web 登录续期', () => {
  it('重试保留请求体和幂等键，下一轮使用轮换后的刷新令牌', async () => {
    request.mockResolvedValueOnce(expired()).mockResolvedValueOnce(renewed()).mockResolvedValueOnce(ok())
    await expect(authedPost('/write', 'old', { amount: 20 }, 'key')).resolves.toEqual({ ok: true })
    expect(request.mock.calls[1]).toMatchObject([`${API_BASE}/auth/refresh`, { body: '{"refresh_token":"refresh"}' }])
    expect(request.mock.calls[2]).toMatchObject([`${API_BASE}/write`, {
      method: 'POST', body: '{"amount":20}', headers: { Authorization: 'Bearer fresh', 'Idempotency-Key': 'key' },
    }])
    request.mockResolvedValueOnce(expired()).mockResolvedValueOnce(renewed()).mockResolvedValueOnce(ok())
    await authedGet('/read', 'fresh')
    expect(request.mock.calls[4][1]?.body).toBe('{"refresh_token":"rotated"}')
    expect(logout).not.toHaveBeenCalled()
  })

  it('重叠的 401 和续期完成后才到达的旧 401 共用一次续期', async () => {
    const late = deferred<Response>()
    const exchange = deferred<Response>()
    request.mockImplementation(async (url, init) => {
      if (url === `${API_BASE}/auth/refresh`) return exchange.promise
      if (new Headers(init?.headers).get('Authorization') === 'Bearer fresh') return ok()
      return url === `${API_BASE}/late` ? late.promise : expired()
    })
    const first = authedGet('/first', 'old')
    const second = authedGet('/second', 'old')
    const last = authedGet('/late', 'old')
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(4))
    exchange.resolve(renewed())
    await Promise.all([first, second])
    late.resolve(expired())
    await expect(last).resolves.toEqual({ ok: true })
    expect(request.mock.calls.filter(([url]) => url === `${API_BASE}/auth/refresh`)).toHaveLength(1)
    expect(logout).not.toHaveBeenCalled()
  })

  it.each([
    ['500', () => Promise.resolve(new Response('unavailable', { status: 500 })), { status: 500 }],
    ['断网', () => Promise.reject(new TypeError('offline')), { message: 'offline' }],
    ['超时', () => Promise.reject(new DOMException('timeout', 'TimeoutError')), { name: 'TimeoutError' }],
    ['取消', () => Promise.reject(new DOMException('aborted', 'AbortError')), { name: 'AbortError' }],
    ['响应不完整', () => Promise.resolve(Response.json({ refresh_token: 'partial' })), { message: 'refresh response missing access_token' }],
  ] as const)('续期%s时保留原始错误和会话，之后可以再次续期', async (_, fail, error) => {
    request.mockResolvedValueOnce(expired()).mockImplementationOnce(fail)
    await expect(authedGet('/read', 'old')).rejects.toMatchObject(error)
    expect(getStoredRefreshToken()).toBe('refresh')
    expect(logout).not.toHaveBeenCalled()
    request.mockResolvedValueOnce(expired()).mockResolvedValueOnce(renewed()).mockResolvedValueOnce(ok())
    await expect(authedGet('/read', 'old')).resolves.toEqual({ ok: true })
    expect(getStoredRefreshToken()).toBe('rotated')
  })

  it('取消一个等待续期的请求不影响其他请求', async () => {
    const controller = new AbortController()
    const exchange = deferred<Response>()
    request.mockResolvedValueOnce(expired()).mockResolvedValueOnce(expired())
      .mockReturnValueOnce(exchange.promise).mockResolvedValueOnce(ok())
    const cancelled = authedGet('/cancelled', 'old', controller.signal)
    const other = authedGet('/other', 'old')
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(3))
    controller.abort()
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' })
    exchange.resolve(renewed())
    await expect(other).resolves.toEqual({ ok: true })
    expect(request.mock.calls[3][0]).toBe(`${API_BASE}/other`)
    expect(logout).not.toHaveBeenCalled()
  })

  it('续期已成功，重试被取消时向调用方抛出 AbortError', async () => {
    const controller = new AbortController()
    request.mockResolvedValueOnce(expired()).mockResolvedValueOnce(renewed())
      .mockImplementationOnce(async (_, init) => {
        controller.abort()
        init?.signal?.throwIfAborted()
        return ok()
      })
    await expect(authedGet('/read', 'old', controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(getStoredRefreshToken()).toBe('rotated')
    expect(logout).not.toHaveBeenCalled()
  })

  it.each([401, 403])('续期接口明确拒绝 (%i) 时并发请求只退出一次', async status => {
    request.mockResolvedValueOnce(expired()).mockResolvedValueOnce(expired())
      .mockResolvedValueOnce(new Response('rejected', { status }))
    const results = await Promise.allSettled([authedGet('/a', 'old'), authedGet('/b', 'old')])
    for (const result of results) expect(result).toMatchObject({ status: 'rejected', reason: { status } })
    expect(logout).toHaveBeenCalledTimes(1)
    expect(getStoredRefreshToken()).toBeNull()
  })

  it('本地没有刷新令牌时退出，且不发空令牌', async () => {
    storage.delete(refreshKey)
    request.mockResolvedValueOnce(expired())
    await expect(authedGet('/read', 'old')).rejects.toMatchObject({ status: 401 })
    expect(request).toHaveBeenCalledTimes(1)
    expect(logout).toHaveBeenCalledTimes(1)
  })

  it.each([401, 403])('重试后业务接口仍返回 %i，交给页面处理且不再次续期', async status => {
    request.mockResolvedValueOnce(expired()).mockResolvedValueOnce(renewed())
      .mockResolvedValueOnce(new Response('denied', { status }))
    await expect(authedGet('/read', 'old')).rejects.toMatchObject({ status, message: 'denied' })
    expect(request).toHaveBeenCalledTimes(3)
    expect(logout).not.toHaveBeenCalled()
  })

  it('单个接口权限不足时直接报告权限错误', async () => {
    request.mockResolvedValueOnce(new Response('denied', { status: 403 }))
    await expect(authedGet('/read', 'old')).rejects.toMatchObject({ status: 403, message: 'denied' })
    expect(request).toHaveBeenCalledTimes(1)
    expect(logout).not.toHaveBeenCalled()
  })

  it.each(['DEVICE_INVALID', 'AUTH_INSUFFICIENT_SCOPE', 'UNAUTHORIZED'])('业务 401 (%s) 不发起续期', async code => {
    request.mockResolvedValueOnce(Response.json({ error: { code, message: 'denied' } }, { status: 401 }))
    await expect(authedPost('/action', 'old', {})).rejects.toMatchObject({ status: 401, code })
    expect(request).toHaveBeenCalledTimes(1)
    expect(logout).not.toHaveBeenCalled()
  })

  it('另一标签页已切换账号时不使用新账号的刷新令牌重放旧写入', async () => {
    configureHttp({ accessToken: 'old', refreshToken: () => refreshAuth('a'), onLogout: logout })
    storage.set(`beecount.user_id.${API_BASE}`, 'b')
    storage.set(refreshKey, 'new-login')
    request.mockResolvedValueOnce(expired())
    await expect(authedPost('/write', 'old', {})).rejects.toMatchObject({ name: 'AbortError' })
    expect(request).toHaveBeenCalledTimes(1)
    expect(getStoredRefreshToken()).toBe('new-login')
    expect(logout).not.toHaveBeenCalled()
  })

  it('旧登录的请求迟到返回 401 时不在新登录下续期或重放', async () => {
    const first = deferred<Response>()
    request.mockReturnValueOnce(first.promise)
    const previous = authedPost('/write', 'old', {})
    configureHttp({ accessToken: 'new', refreshToken: refreshAuth, onLogout: logout })
    first.resolve(expired())
    await expect(previous).rejects.toMatchObject({ status: 401, code: 'AUTH_INVALID_TOKEN' })
    expect(request).toHaveBeenCalledTimes(1)
    expect(logout).not.toHaveBeenCalled()
  })

  it('未携带错误码的 401 也能续期，重试断网只返回网络错误', async () => {
    const offline = new TypeError('offline')
    request.mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(renewed()).mockRejectedValueOnce(offline).mockResolvedValueOnce(ok())
    await expect(authedGet('/read', 'old')).rejects.toBe(offline)
    await authedGet('/next', 'old')
    expect(request.mock.calls[3][1]?.headers).toMatchObject({ Authorization: 'Bearer fresh' })
    expect(getStoredRefreshToken()).toBe('rotated')
    expect(logout).not.toHaveBeenCalled()
  })

  it('附件重试后仍可以读取文件名和二进制响应体', async () => {
    request.mockResolvedValueOnce(expired()).mockResolvedValueOnce(renewed()).mockResolvedValueOnce(
      new Response('file content', { headers: { 'Content-Disposition': 'attachment; filename="test.txt"' } }),
    )
    const result = await downloadAttachment('old', 'file')
    expect(result.fileName).toBe('test.txt')
    expect(await result.blob.text()).toBe('file content')
  })

  it('续期后重用原上传表单，由浏览器设置 multipart 边界', async () => {
    request.mockResolvedValueOnce(expired()).mockResolvedValueOnce(renewed()).mockResolvedValueOnce(ok())
    await uploadProfileAvatar('old', new File(['image'], 'avatar.png'))
    const retry = request.mock.calls[2][1]!
    expect(retry.body).toBeInstanceOf(FormData)
    expect(retry.body).toBe(request.mock.calls[0][1]?.body)
    expect(new Headers(retry.headers).has('Content-Type')).toBe(false)
  })

  it('续期后仍能按事件读取 SSE 响应流', async () => {
    request.mockResolvedValueOnce(expired()).mockResolvedValueOnce(renewed())
      .mockResolvedValueOnce(new Response('data: {"type":"chunk","text":"OK"}\n\ndata: {"type":"done"}\n\n'))
    const events = []
    for await (const event of streamAsk('old', { query: 'test', locale: 'zh-CN' })) events.push(event)
    expect(events).toEqual([{ type: 'chunk', text: 'OK' }, { type: 'done' }])
    expect(request.mock.calls[2][1]?.headers).toMatchObject({ Accept: 'text/event-stream', Authorization: 'Bearer fresh' })
  })

  it.each([200, 401])('旧会话续期迟到 (%i) 不覆盖或清除新登录，不重放旧写入', async status => {
    const exchange = deferred<Response>()
    request.mockResolvedValueOnce(expired()).mockReturnValueOnce(exchange.promise)
    const previous = authedPost('/write', 'old', {})
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2))
    storage.set(refreshKey, 'new-login')
    configureHttp({ refreshToken: refreshAuth, onLogout: logout })
    exchange.resolve(status === 200 ? renewed() : expired())
    await expect(previous).rejects.toBeDefined()
    expect(getStoredRefreshToken()).toBe('new-login')
    expect(request).toHaveBeenCalledTimes(2)
    expect(logout).not.toHaveBeenCalled()
  })
})
