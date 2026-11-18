import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Plugin, ResolvedConfig } from 'vite'

function listPublicFiles(dir: string, root = dir): string[] {
  let entries: string[]
  try { entries = readdirSync(dir) } catch { return [] }
  return entries.flatMap((name) => {
    const full = join(dir, name)
    return statSync(full).isDirectory() ? listPublicFiles(full, root) : [relative(root, full).split('\\').join('/')]
  })
}

/** Gera sw.js no build com a versão e a lista exata de arquivos do build. */
export function serviceWorkerPlugin(): Plugin {
  let config: ResolvedConfig
  return {
    name: 'dashboard-estudos-service-worker',
    apply: 'build',
    configResolved(resolved) {
      config = resolved
    },
    generateBundle(_options, bundle) {
      const base = config.base.endsWith('/') ? config.base : `${config.base}/`
      const publicFiles = config.publicDir ? listPublicFiles(config.publicDir) : []
      // _headers (Cloudflare), arquivos ocultos, mapas e o próprio sw.js nunca entram no cache.
      const files = [...new Set([...Object.keys(bundle), ...publicFiles, 'index.html'])]
        .filter((file) => !file.endsWith('.map') && file !== 'sw.js' && !/(^|\/)[._]/.test(file))
        .sort()
      // index.html é guardado pelo endereço da raiz: o Cloudflare Pages redireciona /index.html -> /
      // e uma resposta redirecionada não pode ser usada para abrir a página offline.
      const precache = files.map((file) => (file === 'index.html' ? base : base + file))
      const version = `${Date.now().toString(36)}-${precache.length}`
      const template = readFileSync(fileURLToPath(new URL('./service-worker.js', import.meta.url)), 'utf8')
      const source = template
        .replace("'__PWA_VERSION__'", JSON.stringify(version))
        .replace('__PWA_PRECACHE__', JSON.stringify(precache, null, 2))
        .replace('__PWA_INDEX__', JSON.stringify(base))
      this.emitFile({ type: 'asset', fileName: 'sw.js', source })
    },
  }
}
