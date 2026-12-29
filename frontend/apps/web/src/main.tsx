import React from 'react'
import { createRoot } from 'react-dom/client'
import {
  LocaleProvider,
  PrimaryColorProvider,
  ThemeProvider,
  ToastProvider,
  applyDocumentLocale,
  applyPrimaryColor,
  applyTheme,
  initialLocale,
  initialPrimaryColor,
  initialThemeMode
} from '@beecount/ui'

import { App } from './App'
import { WebConfigProvider } from './context/WebConfigContext'
import { dictionaries } from './i18n'
import { setupInstallPrompt } from './lib/pwa-install'
import { setupLaunchQueue } from './lib/pwa-launch'
import { setupServiceWorkerUpdates } from './lib/pwa-sw-update'
import './styles.css'

applyTheme(initialThemeMode())
applyDocumentLocale(initialLocale())
// 启动时立刻 apply primary color，避免 React hydration 前首屏闪烁默认金色。
applyPrimaryColor(initialPrimaryColor())

// File Handler:订阅 launchQueue,接住「双击 .csv 用蜜蜂记账打开」的文件
setupLaunchQueue()

// PWA install prompt:接住 beforeinstallprompt,延后到 engagement 达标再弹
setupInstallPrompt()

// 版本清单随 sw.js 发布。更新检查和预缓存不阻塞 React 首屏。
if ('serviceWorker' in navigator) {
  navigator.serviceWorker
    .register('/sw.js', { scope: '/', updateViaCache: 'none' })
    .then(setupServiceWorkerUpdates)
    .catch((err) => console.warn('[pwa] sw register failed', err))
}

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <LocaleProvider dictionaries={dictionaries}>
      <ThemeProvider>
        <PrimaryColorProvider>
          <ToastProvider>
            <WebConfigProvider>
              <App />
            </WebConfigProvider>
          </ToastProvider>
        </PrimaryColorProvider>
      </ThemeProvider>
    </LocaleProvider>
  </React.StrictMode>
)
