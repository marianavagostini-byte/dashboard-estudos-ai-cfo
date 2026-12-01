import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import test from 'node:test'

const root = new URL('../', import.meta.url)
const read = (path) => readFileSync(new URL(path, root), 'utf8').replace(/\r\n/g, '\n')
const pngSize = (path) => {
  const data = readFileSync(new URL(path, root))
  assert.equal(data.subarray(1, 4).toString(), 'PNG', `${path} não é PNG`)
  return `${data.readUInt32BE(16)}x${data.readUInt32BE(20)}`
}

test('manifesto PWA é válido e instalável (campos, escopo, cores, idioma, ícones)', () => {
  const manifest = JSON.parse(read('public/manifest.webmanifest'))
  assert.equal(manifest.name, 'Dashboard de Estudos')
  assert.equal(manifest.short_name, 'Estudos')
  assert.equal(manifest.display, 'standalone')
  assert.equal(manifest.lang, 'pt-BR')
  assert.equal(manifest.start_url, './')
  assert.equal(manifest.scope, './')
  assert.match(manifest.theme_color, /^#[0-9a-f]{6}$/i)
  assert.match(manifest.background_color, /^#[0-9a-f]{6}$/i)
  const sizes = manifest.icons.map((icon) => `${icon.sizes}:${icon.purpose}`)
  assert.ok(sizes.includes('192x192:any') && sizes.includes('512x512:any') && sizes.includes('512x512:maskable'))
  for (const icon of manifest.icons) {
    assert.ok(existsSync(new URL(`public/${icon.src}`, root)), `${icon.src} não existe`)
    assert.equal(pngSize(`public/${icon.src}`), icon.sizes, `${icon.src} com tamanho errado`)
  }
  assert.equal(pngSize('public/icons/apple-touch-icon.png'), '180x180')
})

test('index.html referencia manifesto, cor do tema e ícone para iOS', () => {
  const html = read('index.html')
  assert.match(html, /<link rel="manifest" href="\/manifest\.webmanifest"/)
  assert.match(html, /<meta name="theme-color" content="#0b1018"/)
  assert.match(html, /<link rel="apple-touch-icon" href="\/icons\/apple-touch-icon\.png"/)
  assert.match(html, /<meta name="apple-mobile-web-app-capable" content="yes"/)
  // black-translucent poria o conteúdo sob a barra de status do iPhone (o CSS não usa safe-area).
  assert.match(html, /<meta name="apple-mobile-web-app-status-bar-style" content="black" \/>/)
})

test('página offline é guardada pela raiz do site (Cloudflare redireciona /index.html -> /)', () => {
  const plugin = read('pwa/vitePwa.ts')
  assert.match(plugin, /file === 'index\.html' \? base : base \+ file/)
  assert.match(plugin, /\.replace\('__PWA_INDEX__', JSON\.stringify\(base\)\)/)
  assert.doesNotMatch(plugin, /`\$\{base\}index\.html`/)
  const headers = read('public/_headers')
  assert.match(headers, /\n\/\n\s+Cache-Control: no-cache/, 'a raiz não pode ficar em cache longo')
})

test('service worker não guarda dados privados nem assume sem confirmação', () => {
  const sw = read('pwa/service-worker.js')
  assert.match(sw, /if \(request\.method !== 'GET'\) return/, 'só GET')
  assert.match(sw, /if \(url\.origin !== self\.location\.origin\) return/, 'nunca intercepta outra origem (Supabase)')
  assert.match(sw, /if \(request\.headers\.has\('authorization'\)\) return/, 'nunca toca em requisições autenticadas')
  assert.doesNotMatch(sw, /cache\.put\(/, 'não grava respostas de rede no cache em tempo de execução')
  assert.doesNotMatch(sw, /indexedDB/, 'não toca no IndexedDB')
  assert.doesNotMatch(sw.split("addEventListener('install'")[1].split('})')[0], /skipWaiting/, 'nova versão espera confirmação')
  assert.match(sw, /event\.data\.type === 'SKIP_WAITING'/)
  assert.match(sw, /key\.startsWith\(CACHE_PREFIX\) && key !== CACHE/, 'remove caches de versões antigas')
  const app = read('src/pwa.ts')
  assert.match(app, /import\.meta\.env\.PROD/, 'não registra em desenvolvimento')
})

test('cabeçalhos do Cloudflare: CSP restrita ao próprio site e aos projetos Supabase', () => {
  const headers = read('public/_headers')
  const csp = headers.split('\n').find((line) => line.includes('Content-Security-Policy'))
  assert.ok(csp)
  assert.match(csp, /default-src 'self'/)
  assert.match(csp, /script-src 'self';/)
  assert.doesNotMatch(csp, /unsafe-eval/)
  assert.doesNotMatch(csp, /\*/)
  const connectSrc = csp.match(/connect-src\s+([^;]+)/)?.[1]?.trim().split(/\s+/)
  assert.deepEqual(connectSrc, [
    "'self'",
    'https://ltyxsmatkkswlsixnvis.supabase.co',
    'https://wtsyevljwtdylsbjsdhr.supabase.co',
  ])
  assert.match(csp, /frame-ancestors 'none'/)
  assert.match(headers, /\/sw\.js\n\s+Cache-Control: no-cache/)
  assert.match(headers, /\/index\.html\n\s+Cache-Control: no-cache/)
})

test('nenhum segredo no frontend nem nos arquivos públicos', () => {
  const files = ['src/cloudSync.ts', 'src/pwa.ts', 'public/_headers', 'public/manifest.webmanifest', 'index.html', 'pwa/service-worker.js', 'vite.config.ts']
  for (const file of files) assert.doesNotMatch(read(file), /service_role|sb_secret_|SUPABASE_SERVICE/i, file)
})

test('estado vazio esclarece o escopo dos dados da origem atual do navegador', () => {
  const app = read('src/App.tsx')
  assert.match(app, /dados desta origem do navegador/)
  assert.match(app, /outro navegador, perfil ou endereço não são acessíveis aqui/)
})

test('Playwright permanece em dependências de desenvolvimento na versão atual', () => {
  const { dependencies = {}, devDependencies = {} } = JSON.parse(read('package.json'))
  assert.equal(dependencies.playwright, undefined)
  assert.equal(devDependencies.playwright, '1.64.1')
})
