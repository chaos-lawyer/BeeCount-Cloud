/* BeeCount Web — 只缓存构建时列出的应用文件。带身份信息的 API 数据由应用分用户存储。 */
const SHELL_PREFIX = 'beecount-web-shell-'
const CACHE_VERSION = SHELL_PREFIX + '__SHELL_REVISION__'
const SHARE_CACHE = 'beecount-share-target-v1'
// Vite 在生产构建时写入所有页面分包、CSS、字体和图标。开发服务器保留空表，不影响 HMR。
const PRECACHE = /* __SHELL_MANIFEST__ */ {}

self.addEventListener('install', (event) => {
  if (!PRECACHE['/index.html']) return
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_VERSION)
    // 发布过程中，缺失的 JS 文件可能被 SPA 回退为 200 的 HTML。
    // 内容校验和原子 addAll 保证只安装一整套同版本文件，失败时继续使用原版。
    const requests = Object.entries(PRECACHE).map(([url, integrity]) =>
      new Request(url, { integrity, cache: 'no-cache', redirect: 'error' })
    )
    try {
      await cache.addAll(requests)
    } catch (error) {
      await caches.delete(CACHE_VERSION)
      throw error
    }
  })())
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys()
    // 用户可能在另一个标签页编辑。保留上一个版本的带哈希分包，直到下次升级。
    const previous = keys.filter(key => key.startsWith(SHELL_PREFIX) && key !== CACHE_VERSION).pop()
    await Promise.all(keys
      .filter(key => (key.startsWith(SHELL_PREFIX) || /^beecount-web-v\d+$/.test(key))
        && key !== CACHE_VERSION && key !== previous)
      .map(key => caches.delete(key)))
    await self.clients.claim()
  })())
})

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') event.waitUntil(self.skipWaiting())
})

self.addEventListener('fetch', (event) => {
  const req = event.request
  const url = new URL(req.url)
  if (url.origin !== self.location.origin || req.headers.has('Authorization')) return
  if (req.method === 'POST' && url.pathname === '/share-receive') {
    event.respondWith(handleShareReceive(req))
    return
  }
  if (req.method !== 'GET' || !PRECACHE['/index.html']) return

  // 只接管 Web 路由，保留地址栏的账本、筛选和快捷入口参数。
  const path = url.pathname
  if (req.mode === 'navigate' && (
    path === '/' || path === '/index.html' || path === '/login' || path === '/app' || path.startsWith('/app/')
  )) {
    event.respondWith(fromShell('/index.html', req))
  } else if (!url.search && (PRECACHE[path] || path.startsWith('/assets/'))) {
    event.respondWith(fromShell(path, req))
  }
})

async function fromShell(path, req) {
  try {
    const current = await caches.match(path, { cacheName: CACHE_VERSION })
    if (current) return current
    if (path.startsWith('/assets/') && !PRECACHE[path]) {
      const keys = await caches.keys()
      const previous = keys.find(key => key.startsWith(SHELL_PREFIX) && key !== CACHE_VERSION)
      const cached = previous && await caches.match(path, { cacheName: previous })
      if (cached) return cached
    }
  } catch {
    // 浏览器可能在存储压力下回收缓存，仍可联网访问。
  }
  return fetch(req)
}

/**
 * 处理 Share Target POST。把 FormData 各字段分别存到 SHARE_CACHE,SPA 路由
 * 进入 /app/share-incoming 后逐个 cache.match 取出消费。设计成单次使用 —
 * SPA 处理完会 caches.delete(SHARE_CACHE)。
 */
async function handleShareReceive(request) {
  try {
    const formData = await request.formData()
    const cache = await caches.open(SHARE_CACHE)

    // 先清掉上一次残留(如果有的话),避免多次 share 串味
    const oldKeys = await cache.keys()
    await Promise.all(oldKeys.map((k) => cache.delete(k)))

    // meta:title / text / url
    const meta = {
      title: formData.get('title') || '',
      text: formData.get('text') || '',
      url: formData.get('url') || '',
      receivedAt: Date.now(),
      fileCount: 0
    }

    // files:支持多个文件,逐个序列化到 cache (key = /share-target/file-<i>)
    // X-File-Name / X-File-Type header 携带原始文件名,前端读出来给 ImportPage
    // 或 AI 提取流。
    const files = formData.getAll('files')
    let fileIndex = 0
    for (const file of files) {
      if (file instanceof File) {
        await cache.put(
          `/share-target/file-${fileIndex}`,
          new Response(file, {
            headers: {
              'Content-Type': file.type || 'application/octet-stream',
              'X-File-Name': encodeURIComponent(file.name)
            }
          })
        )
        fileIndex += 1
      }
    }
    meta.fileCount = fileIndex

    await cache.put(
      '/share-target/meta',
      new Response(JSON.stringify(meta), {
        headers: { 'Content-Type': 'application/json' }
      })
    )

    return Response.redirect('/app/share-incoming', 303)
  } catch (err) {
    // 失败也要给个回退,不然浏览器会停在 about:blank
    // eslint-disable-next-line no-console
    console.warn('[sw] share-receive failed', err)
    return Response.redirect('/app/transactions?share-error=1', 303)
  }
}
