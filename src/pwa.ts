import { useEffect, useState } from 'react'

/* Registro do service worker e aviso de nova versão.
   A troca de versão só acontece quando a usuária clica em "Atualizar";
   os dados ficam no IndexedDB e não são afetados pela atualização. */

type Listener = (available: boolean) => void
const listeners = new Set<Listener>()
let waitingWorker: ServiceWorker | null = null
let updateRequested = false

function notify(worker: ServiceWorker | null) {
  waitingWorker = worker
  for (const listener of listeners) listener(Boolean(worker))
}

export function registerServiceWorker(): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return
  const swUrl = `${import.meta.env.BASE_URL}sw.js`
  window.addEventListener('load', () => {
    navigator.serviceWorker.register(swUrl, { scope: import.meta.env.BASE_URL }).then((registration) => {
      if (registration.waiting && navigator.serviceWorker.controller) notify(registration.waiting)
      registration.addEventListener('updatefound', () => {
        const installing = registration.installing
        installing?.addEventListener('statechange', () => {
          // Só é "nova versão" se já havia uma versão controlando a página.
          if (installing.state === 'installed' && navigator.serviceWorker.controller) notify(installing)
        })
      })
      const check = () => { void registration.update().catch(() => undefined) }
      document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check() })
      window.setInterval(check, 60 * 60 * 1000)
    }).catch((error: unknown) => {
      console.warn('Service worker não registrado:', error)
    })
    // Recarrega só quando a troca foi pedida pela usuária (a 1ª instalação também troca o controlador).
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!updateRequested) return
      updateRequested = false
      window.location.reload()
    })
  })
}

export function usePwaUpdate(): { updateAvailable: boolean; applyUpdate: () => void } {
  const [updateAvailable, setUpdateAvailable] = useState(Boolean(waitingWorker))
  useEffect(() => {
    listeners.add(setUpdateAvailable)
    return () => { listeners.delete(setUpdateAvailable) }
  }, [])
  return {
    updateAvailable,
    applyUpdate: () => {
      if (!waitingWorker) return
      updateRequested = true
      waitingWorker.postMessage({ type: 'SKIP_WAITING' })
    },
  }
}
