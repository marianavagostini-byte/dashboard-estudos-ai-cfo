/* Service worker do Dashboard de Estudos (gerado no build por pwa/vitePwa.ts).
   Regras de segurança:
   - Só guarda os arquivos do próprio build (lista fixa abaixo), em um cache por versão.
   - Nunca intercepta requisições de outra origem (Supabase e links externos) nem
     requisições com Authorization: tokens e dados privados nunca vão para o Cache Storage.
   - Navegação: rede primeiro; sem rede, usa a página inicial (raiz do site) da mesma versão em cache.
   - A nova versão só assume quando a usuária confirma (mensagem SKIP_WAITING).
   - Dados ficam no IndexedDB, que o service worker não toca. */
const VERSION = '__PWA_VERSION__'
const CACHE_PREFIX = 'dashboard-estudos-'
const CACHE = CACHE_PREFIX + VERSION
const PRECACHE = __PWA_PRECACHE__
const INDEX = __PWA_INDEX__
const PRECACHE_PATHS = new Set(PRECACHE.map((url) => new URL(url, self.location.href).pathname))

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(PRECACHE.map((url) => new Request(url, { cache: 'reload' })))),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys()
    await Promise.all(keys.filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE).map((key) => caches.delete(key)))
    await self.clients.claim()
  })())
})

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting()
})

self.addEventListener('fetch', (event) => {
  const request = event.request
  if (request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin) return
  if (request.headers.has('authorization')) return

  if (request.mode === 'navigate') {
    event.respondWith(fetch(request).catch(async () => {
      const cached = await caches.match(INDEX, { cacheName: CACHE })
      return cached || Response.error()
    }))
    return
  }

  if (PRECACHE_PATHS.has(url.pathname)) {
    event.respondWith(
      caches.match(request, { cacheName: CACHE, ignoreSearch: true }).then((cached) => cached || fetch(request)),
    )
  }
})
