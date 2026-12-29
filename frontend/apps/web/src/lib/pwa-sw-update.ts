/** 后台安装完整的新版本后提示用户。首次获得控制权或别的标签页确认升级都不应打断正在填写的表单。 */
export const SW_UPDATE_EVENT = 'pwa:sw-update-available'
export const SW_UPDATE_ACCEPT_EVENT = 'pwa:sw-update-accept'

let activeRegistration: ServiceWorkerRegistration | null = null
let reloadAvailable = false

/** 更新可能在登录页就已就绪，此时 AppShell 的提示组件还未挂载。 */
export function hasServiceWorkerUpdate(): boolean {
  return reloadAvailable || Boolean(activeRegistration?.waiting && navigator.serviceWorker.controller)
}

export function setupServiceWorkerUpdates(registration: ServiceWorkerRegistration): void {
  activeRegistration = registration
  if (hasServiceWorkerUpdate()) dispatchUpdateAvailable()

  function watchInstall() {
    const sw = registration.installing
    if (!sw) return
    sw.addEventListener('statechange', () => {
      if (sw.state === 'installed' && navigator.serviceWorker.controller) dispatchUpdateAvailable()
    })
  }
  watchInstall()
  registration.addEventListener('updatefound', watchInstall)

  let controlled = Boolean(navigator.serviceWorker.controller)
  let accepted = false
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!controlled) {
      controlled = true
      return
    }
    if (accepted) {
      window.location.reload()
    } else {
      reloadAvailable = true
      dispatchUpdateAvailable()
    }
  })

  window.addEventListener(SW_UPDATE_ACCEPT_EVENT, () => {
    if (registration.waiting) {
      accepted = true
      registration.waiting.postMessage({ type: 'SKIP_WAITING' })
    } else if (reloadAvailable) {
      window.location.reload()
    }
  })

  // 长期开着的标签页也能收到更新。离线检查失败不影响本地使用。
  setInterval(() => registration.update().catch(() => undefined), 30 * 60 * 1000)
}

function dispatchUpdateAvailable(): void {
  window.dispatchEvent(new CustomEvent(SW_UPDATE_EVENT))
}

export function acceptServiceWorkerUpdate(): void {
  window.dispatchEvent(new CustomEvent(SW_UPDATE_ACCEPT_EVENT))
}
