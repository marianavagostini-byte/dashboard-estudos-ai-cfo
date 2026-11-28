import { createServer } from 'node:http'
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { extname, isAbsolute, relative, resolve, sep } from 'node:path'

const mimeTypes = {
  '.css': 'text/css; charset=utf-8',
  '.gif': 'image/gif',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.webmanifest': 'application/manifest+json',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
}

export function readBuildBasePath(root) {
  const swPath = resolve(root, 'sw.js')
  if (!existsSync(swPath)) throw new Error(`Service worker ausente no build: ${swPath}`)
  const source = readFileSync(swPath, 'utf8')
  const match = source.match(/const INDEX\s*=\s*("(?:\\.|[^"\\])*")/)
  if (!match) throw new Error('Não foi possível determinar o base path a partir de sw.js.')

  const basePath = JSON.parse(match[1])
  let parsed
  try {
    parsed = new URL(basePath, 'http://e2e.invalid')
  } catch {
    throw new Error(`Base path inválido no build: ${basePath}`)
  }
  if (!basePath.startsWith('/') || !basePath.endsWith('/') || parsed.origin !== 'http://e2e.invalid' || parsed.pathname !== basePath || parsed.search || parsed.hash) {
    throw new Error(`Base path inválido no build: ${basePath}`)
  }
  return basePath
}

function isWithinRoot(root, candidate) {
  const pathFromRoot = relative(root, candidate)
  return pathFromRoot !== '..' && !pathFromRoot.startsWith(`..${sep}`) && !isAbsolute(pathFromRoot)
}

function respond(res, status, body) {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
  res.end(body)
}

export function createBuildStaticServer({ getRoot, basePath, contentSecurityPolicy }) {
  return createServer((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { allow: 'GET, HEAD' })
      res.end()
      return
    }

    let pathname
    let search
    try {
      const url = new URL(req.url, 'http://e2e.invalid')
      pathname = decodeURIComponent(url.pathname)
      search = url.search
    } catch {
      respond(res, 400, 'Invalid URL')
      return
    }

    if (pathname === `${basePath}index` || pathname === `${basePath}index.html`) {
      res.writeHead(308, { location: `${basePath}${search}`, 'cache-control': 'no-cache' })
      res.end()
      return
    }
    if (!pathname.startsWith(basePath)) {
      respond(res, 404, 'Not found')
      return
    }

    let root
    let candidate
    try {
      root = realpathSync(getRoot())
      const relativePath = pathname.slice(basePath.length)
      candidate = resolve(root, relativePath || 'index.html')
    } catch {
      respond(res, 404, 'Not found')
      return
    }
    if (!isWithinRoot(root, candidate) || !existsSync(candidate)) {
      respond(res, 404, 'Not found')
      return
    }

    let file
    try {
      if (!statSync(candidate).isFile()) {
        respond(res, 404, 'Not found')
        return
      }
      file = realpathSync(candidate)
    } catch {
      respond(res, 404, 'Not found')
      return
    }
    if (!isWithinRoot(root, file)) {
      respond(res, 404, 'Not found')
      return
    }

    const headers = {
      'content-type': mimeTypes[extname(file).toLowerCase()] ?? 'application/octet-stream',
      'cache-control': 'no-cache',
    }
    if (contentSecurityPolicy) headers['content-security-policy'] = contentSecurityPolicy
    res.writeHead(200, headers)
    res.end(req.method === 'HEAD' ? undefined : readFileSync(file))
  })
}
