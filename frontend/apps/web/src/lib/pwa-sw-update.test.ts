import { afterEach, describe, expect, it, vi } from 'vitest'

async function setup(controlled: boolean, waiting: ServiceWorker | null = null) {
  vi.useFakeTimers()
  const reload = vi.fn()
  const serviceWorker = Object.assign(new EventTarget(), { controller: controlled ? {} : null })
  const registration = Object.assign(new EventTarget(), {
    waiting,
    installing: null as ServiceWorker | null,
    update: vi.fn().mockResolvedValue(undefined),
  })
  vi.stubGlobal('window', Object.assign(new EventTarget(), { location: { reload } }))
  vi.stubGlobal('navigator', { serviceWorker })
  const updates = await import('./pwa-sw-update')
  const offered = vi.fn()
  window.addEventListener(updates.SW_UPDATE_EVENT, offered)
  updates.setupServiceWorkerUpdates(registration as unknown as ServiceWorkerRegistration)
  return { ...updates, registration, serviceWorker, reload, offered }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('离线应用更新', () => {
  it('首次接管不会刷新当前页面，后台检查失败也不影响已打开的页面', async () => {
    const { serviceWorker, registration, reload, offered } = await setup(false)
    serviceWorker.controller = {}
    serviceWorker.dispatchEvent(new Event('controllerchange'))
    registration.update.mockRejectedValueOnce(new TypeError('offline'))
    await vi.advanceTimersByTimeAsync(30 * 60 * 1000)
    expect(registration.update).toHaveBeenCalledTimes(1)
    expect(reload).not.toHaveBeenCalled()
    expect(offered).not.toHaveBeenCalled()
  })

  it('更新包完整安装后提示，用户确认并完成接管后才刷新', async () => {
    const { registration, offered, serviceWorker, acceptServiceWorkerUpdate, reload } = await setup(true)
    const worker = Object.assign(new EventTarget(), { state: 'installing', postMessage: vi.fn() })
    registration.installing = worker as unknown as ServiceWorker
    registration.dispatchEvent(new Event('updatefound'))
    expect(offered).not.toHaveBeenCalled()
    registration.waiting = registration.installing
    worker.state = 'installed'
    worker.dispatchEvent(new Event('statechange'))
    expect(offered).toHaveBeenCalledTimes(1)
    expect(worker.postMessage).not.toHaveBeenCalled()
    acceptServiceWorkerUpdate()
    expect(worker.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' })
    expect(reload).not.toHaveBeenCalled()
    serviceWorker.dispatchEvent(new Event('controllerchange'))
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('登录后仍能发现已有更新，其他标签页更新时不打断本页编辑', async () => {
    const { registration, serviceWorker, hasServiceWorkerUpdate, acceptServiceWorkerUpdate, reload } =
      await setup(true, {} as ServiceWorker)
    expect(hasServiceWorkerUpdate()).toBe(true)
    registration.waiting = null
    serviceWorker.dispatchEvent(new Event('controllerchange'))
    expect(reload).not.toHaveBeenCalled()
    expect(hasServiceWorkerUpdate()).toBe(true)
    acceptServiceWorkerUpdate()
    expect(reload).toHaveBeenCalledTimes(1)
  })
})
