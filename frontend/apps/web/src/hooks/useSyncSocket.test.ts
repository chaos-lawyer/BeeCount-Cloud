import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { configureHttp } from '@beecount/api-client'
import { useSyncSocket } from './useSyncSocket'

// 在 Node 环境中运行真实的连接与定时器逻辑。
let cleanup: () => void
vi.mock('react', () => ({
  useRef: (current: unknown) => ({ current }),
  useState: (initial: unknown) => [initial, vi.fn()],
  useEffect: (run: () => () => void) => { cleanup = run() },
}))

const sockets: StubSocket[] = []
class StubSocket {
  static OPEN = 1
  static CLOSING = 2
  readyState = StubSocket.OPEN
  onopen!: () => void
  onclose!: (event: { code: number; reason: string }) => void
  send = vi.fn()
  close = vi.fn()
  constructor() { sockets.push(this) }
}

const logout = vi.fn()
beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('window', new EventTarget())
  vi.stubGlobal('document', new EventTarget())
  vi.stubGlobal('WebSocket', StubSocket)
  configureHttp({ accessToken: 'old', refreshToken: vi.fn(), onLogout: logout.mockClear() })
  useSyncSocket({ token: 'old', buildUrl: () => 'ws://localhost/test' })
  sockets[0].onopen()
})

afterEach(() => {
  cleanup()
  configureHttp({})
  sockets.length = 0
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('WebSocket 设备撤销', () => {
  it('当前设备被移除后停止心跳和重连，恢复网络或前台也不续接', () => {
    sockets[0].onclose({ code: 4401, reason: 'device_revoked' })
    window.dispatchEvent(new Event('online'))
    document.dispatchEvent(new Event('visibilitychange'))
    vi.advanceTimersByTime(60_000)
    expect(logout).toHaveBeenCalledTimes(1)
    expect(logout).toHaveBeenCalledWith('device_revoked')
    expect(sockets).toHaveLength(1)
    expect(sockets[0].send).not.toHaveBeenCalled()
  })

  it('旧登录的撤销通知不退出新登录', () => {
    configureHttp({ accessToken: 'new', refreshToken: vi.fn(), onLogout: logout })
    sockets[0].onclose({ code: 4401, reason: 'device_revoked' })
    expect(logout).not.toHaveBeenCalled()
  })

  it.each([[4401, 'invalid_token'], [1006, '']])('其他断开原因 %i 保留会话并重连', (code, reason) => {
    sockets[0].onclose({ code, reason })
    vi.advanceTimersByTime(1000)
    expect(sockets).toHaveLength(2)
    sockets[0].onclose({ code: 4401, reason: 'device_revoked' })
    expect(logout).not.toHaveBeenCalled()
  })
})
