import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadCursor, startPoller } from './sync-client'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('Web 同步补拉', () => {
  it('首轮请求未完成时合并连接和可见事件，后续重连使用已保存的游标', async () => {
    vi.useFakeTimers()
    const storage = new Map<string, string>()
    vi.stubGlobal('window', { localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    } })
    const fetch = vi.fn().mockResolvedValueOnce(
      Response.json({ changes: [{ change_id: 41 }], server_cursor: 41, has_more: false })
    ).mockResolvedValueOnce(
      Response.json({ changes: [], server_cursor: 41, has_more: false })
    )
    vi.stubGlobal('fetch', fetch)
    const onChanges = vi.fn()
    const poller = startPoller({ token: 'test', userId: 'a', deviceId: 'web', onChanges })
    try {
      await Promise.all([poller.tickNow(), poller.tickNow()])
      await vi.advanceTimersByTimeAsync(0)
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(onChanges).toHaveBeenCalledWith([{ change_id: 41 }])
      await poller.tickNow()
      expect(fetch).toHaveBeenCalledTimes(2)
      expect(fetch.mock.calls[1][0]).toContain('since=41')
      expect(onChanges).toHaveBeenCalledTimes(1)
    } finally {
      poller.stop()
    }
  })

  it('续期重建轮询时，停止的旧轮询不能提交尚未分发的游标', async () => {
    vi.useFakeTimers()
    const storage = new Map<string, string>()
    vi.stubGlobal('window', { localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    } })
    let finish!: (response: Response) => void
    const fetch = vi.fn().mockResolvedValueOnce(
      Response.json({ changes: [{ change_id: 1 }], server_cursor: 1, has_more: true })
    ).mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve }))
    vi.stubGlobal('fetch', fetch)
    const onChanges = vi.fn()
    const poller = startPoller({ token: 'old', userId: 'a', deviceId: 'web', onChanges })
    await vi.advanceTimersByTimeAsync(0)
    expect(fetch.mock.calls[1][0]).toContain('since=1')
    poller.stop()
    finish(Response.json({ changes: [{ change_id: 2 }], server_cursor: 2, has_more: false }))
    await vi.advanceTimersByTimeAsync(0)
    expect(loadCursor('a')).toBe(0)
    expect(onChanges).not.toHaveBeenCalled()
  })
})
