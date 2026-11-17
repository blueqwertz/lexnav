const PREFIX = 'lexnav-shell-'
const CACHE = PREFIX + '__BUILD__'
const SHELL = __SHELL__

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE)
    await cache.addAll(SHELL.map((path) => new Request(path, {
      credentials: 'omit',
      cache: 'reload',
      redirect: 'error'
    })))
  })())
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys()
    await Promise.all(names.filter((name) => name.startsWith(PREFIX) && name !== CACHE)
      .map((name) => caches.delete(name)))
    await self.clients.claim()
  })())
})

self.addEventListener('message', (event) => {
  if (event.data === 'activate-update') event.waitUntil(self.skipWaiting())
})

self.addEventListener('fetch', (event) => {
  const request = event.request
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin) return
  const path = request.mode === 'navigate' && url.pathname === '/' ? '/' : url.pathname + url.search
  if (!SHELL.includes(path)) return
  event.respondWith((async () => {
    const cache = await caches.open(CACHE)
    return await cache.match(path) ?? fetch(request)
  })())
})
