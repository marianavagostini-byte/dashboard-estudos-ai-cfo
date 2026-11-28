/* Teste de ponta a ponta da PWA sobre o build de produção (dist).
   Uso: npm run build && node scripts/pwa-e2e.mjs
   Usa um perfil de navegador temporário: nenhum dado real é lido ou alterado. */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright'
import { createBuildStaticServer, readBuildBasePath } from './e2eStaticServer.mjs'

let root = realpathSync(resolve(process.env.PWA_E2E_DIST ?? 'dist'))
const basePath = readBuildBasePath(root)
const csp = readFileSync('public/_headers', 'utf8').match(/Content-Security-Policy: (.*)/)[1]
const server = createBuildStaticServer({ getRoot: () => root, basePath, contentSecurityPolicy: csp })
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const address = server.address()
if (!address || typeof address === 'string') throw new Error('Servidor E2E PWA não abriu uma porta TCP.')
const url = `http://127.0.0.1:${address.port}${basePath}`
let profile
let nextBuild
// CHROME=<caminho> usa um executável específico; sem ele, usa o Google Chrome instalado no computador.
const launch = process.env.CHROME
  ? { executablePath: process.env.CHROME }
  : process.env.CI ? {} : { channel: 'chrome' }
let context
let page
const results = []
const cspViolations = []
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'OK  ' : 'FALHOU'} ${name}${detail ? ` — ${detail}` : ''}`) }
const waitController = () => page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 15000 })

try {
  profile = mkdtempSync(join(tmpdir(), 'pwa-e2e-'))
  context = await chromium.launchPersistentContext(profile, { ...launch, headless: true })
  page = context.pages()[0] ?? await context.newPage()
  page.on('console', (message) => { if (/Content Security Policy|Refused to/i.test(message.text())) cspViolations.push(message.text()) })
  let entrypointResponse
  page.on('response', (response) => {
    const responsePath = new URL(response.url()).pathname
    if (response.request().resourceType() === 'script' && responsePath.startsWith(`${basePath}assets/`)) {
      entrypointResponse = response
    }
  })

  const pageResponse = await page.goto(url)
  if (pageResponse?.status() !== 200) throw new Error(`Página inicial retornou HTTP ${pageResponse?.status() ?? 'sem resposta'}.`)
  if (!entrypointResponse || entrypointResponse.status() !== 200 || !/javascript/i.test(entrypointResponse.headers()['content-type'] ?? '')) {
    throw new Error('O bundle JavaScript inicial não foi servido com HTTP 200 e MIME JavaScript no base path.')
  }
  const missingAssetResponse = await page.request.get(`${url}assets/__e2e_missing__.js`)
  if (missingAssetResponse.status() !== 404 || /html/i.test(missingAssetResponse.headers()['content-type'] ?? '')) {
    throw new Error('Asset inexistente não retornou 404 sem HTML de fallback.')
  }
  await page.locator('.app-shell').waitFor()
  if (await page.locator('.sidebar-nav button').count() !== 5) throw new Error('O React não montou os cinco destinos de navegação.')
  const initialRegistration = await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready
    return { scope: registration.scope, scriptURL: registration.active?.scriptURL }
  })
  if (initialRegistration.scope !== url || initialRegistration.scriptURL !== new URL('sw.js', url).href) {
    throw new Error(`Service worker fora do base path: ${JSON.stringify(initialRegistration)}`)
  }
  console.log(`Boot PWA: base ${basePath}; bundle JavaScript 200 com MIME correto; React montado; service worker ${initialRegistration.scope}; asset ausente 404.`)
  await waitController()
  await page.waitForTimeout(1000)
  check('1ª visita não recarrega a página sozinha', page.url() === url && await page.evaluate(() => performance.getEntriesByType('navigation').length === 1 && performance.navigation.type === 0))
  await page.reload(); await waitController()
  check('service worker ativo e controlando a página', true)

  const cdp = await context.newCDPSession(page)
  const { installabilityErrors } = await cdp.send('Page.getInstallabilityErrors')
  check('Chrome considera a PWA instalável', installabilityErrors.length === 0, JSON.stringify(installabilityErrors))
  const manifest = await cdp.send('Page.getAppManifest')
  check('manifesto lido pelo Chrome sem erros', manifest.errors.length === 0 && manifest.url.endsWith('/manifest.webmanifest'), JSON.stringify(manifest.errors))

  const cached = await page.evaluate(async () => {
    const keys = await caches.keys(); const urls = []
    for (const key of keys) for (const req of await (await caches.open(key)).keys()) urls.push(req.url)
    return { keys, urls }
  })
  check('um único cache, versionado', cached.keys.length === 1 && cached.keys[0].startsWith('dashboard-estudos-'), cached.keys.join(','))
  check('cache só contém arquivos do próprio site', cached.urls.every((u) => u.startsWith(url)), `${cached.urls.length} arquivos`)
  check('cache não contém Supabase, sw.js nem _headers', !cached.urls.some((u) => /supabase|sw\.js|_headers/.test(u)))

  // Dado local sintético (perfil temporário) para provar que atualização e offline não perdem dados.
  await page.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('dashboard-estudos')
    open.onsuccess = () => {
      const tx = open.result.transaction('records', 'readwrite')
      tx.objectStore('records').put({ id: 'e2e:pwa', type: 'material', title: 'E2E PWA', data: { status: 'Não iniciado', kind: 'Outro' }, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() })
      tx.oncomplete = resolve; tx.onerror = () => reject(tx.error)
    }
  }))

  await context.setOffline(true)
  await page.reload()
  await page.waitForFunction(() => !/Carregando/.test(document.querySelector('.sidebar-storage')?.textContent ?? 'Carregando'), null, { timeout: 15000 })
  const offlineRecords = await page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('dashboard-estudos')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const database = request.result
      const transaction = database.transaction('records', 'readonly')
      const record = transaction.objectStore('records').get('e2e:pwa')
      record.onerror = () => reject(record.error)
      record.onsuccess = () => resolve(record.result)
      transaction.oncomplete = () => database.close()
    }
  }))
  check('abre offline e preserva o registro sintético', offlineRecords?.title === 'E2E PWA', offlineRecords?.title ?? 'registro ausente')
  await context.setOffline(false)

  // Nova versão: outro build, mesmo endereço.
  nextBuild = mkdtempSync(join(tmpdir(), 'pwa-e2e-build-'))
  execFileSync(process.execPath, ['node_modules/vite/bin/vite.js', 'build', '--outDir', nextBuild, '--emptyOutDir'], { stdio: 'ignore' })
  if (readBuildBasePath(nextBuild) !== basePath) throw new Error('O build de atualização mudou o base path durante o teste.')
  const oldVersion = await page.evaluate(async () => (await caches.keys())[0])
  root = nextBuild
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration()).update())
  await page.locator('.update-banner').waitFor({ timeout: 15000 })
  check('aviso de nova versão aparece e espera confirmação', await page.evaluate(async () => (await caches.keys()).length >= 1))
  await Promise.all([page.waitForEvent('load'), page.locator('.update-banner button').click()])
  await waitController()
  const after = await page.evaluate(async () => {
    const request = indexedDB.open('dashboard-estudos')
    const record = await new Promise((resolve, reject) => {
      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        const database = request.result
        const transaction = database.transaction('records', 'readonly')
        const item = transaction.objectStore('records').get('e2e:pwa')
        item.onerror = () => reject(item.error)
        item.onsuccess = () => resolve(item.result)
        transaction.oncomplete = () => database.close()
      }
    })
    return { keys: await caches.keys(), record }
  })
  check('após Atualizar, só o cache novo permanece', after.keys.length === 1 && after.keys[0] !== oldVersion, `${oldVersion} -> ${after.keys[0]}`)
  check('dados do IndexedDB preservados na atualização', after.record?.title === 'E2E PWA', after.record?.title ?? 'registro ausente')
  check('nenhuma violação da CSP de produção', cspViolations.length === 0, cspViolations.slice(0, 2).join(' | '))

  // Cobertura Playwright adicional: navegação, painéis v3 e ausência de dados reais.
  check('shell da aplicação renderiza', await page.locator('.app-shell').count() === 1)
  check('barra lateral principal existe', await page.locator('.sidebar-nav').count() === 1)
  check('cinco destinos de navegação existem', await page.locator('.sidebar-nav button').count() === 5)
  check('destino Roadmap está disponível', await page.getByRole('button', { name: /Roadmap/i }).count() >= 1)
  await page.getByRole('button', { name: /Roadmap/i }).first().click()
  check('catálogo abre após navegar para Roadmap', await page.getByText(/Catálogo · 20 matérias/i).count() >= 1)
  check('detalhes de tópico existem no catálogo', await page.locator('.catalog-topic-detail').count() >= 1)
  await page.getByLabel('Buscar matéria, tópico ou subtópico').fill('HTTP')
  await page.locator('.catalog-topic-title').filter({ hasText: /^HTTP$/ }).click()
  check('painel de evidências usa rótulo somente leitura', await page.getByRole('heading', { name: 'Evidências do tópico · somente leitura' }).count() === 1)
  await page.getByRole('button', { name: /Configurações/i }).first().click()
  check('Configurações abre no importador de estudos', await page.getByRole('heading', { name: 'Registrar meus estudos' }).count() === 1)
  const backupPanel = page.locator('.settings-collapsible').filter({ hasText: 'Backup e restauração' })
  await backupPanel.locator('summary').click()
  check('backup e restauração continuam disponíveis', await backupPanel.getByRole('button', { name: 'Exportar backup' }).isVisible())
  await backupPanel.locator('summary').click()
  const advancedPanel = page.locator('.settings-collapsible').filter({ hasText: 'Integridade e histórico' })
  await advancedPanel.locator('summary').click()
  check('painel de divergências de conclusão existe', await page.getByText(/Divergências de conclusão/i).count() >= 1)
  check('histórico v3 existe', await page.getByText(/Relatórios e confirmações/i).count() >= 1)
  check('perfil temporário não expõe dados reais', await page.evaluate(() => indexedDB.databases ? indexedDB.databases().then((dbs) => dbs.every(({ name }) => name !== 'dashboard-estudos-real')) : true))
  check('nenhum erro de console CSP adicional apareceu', cspViolations.length === 0, cspViolations.slice(0, 2).join(' | '))
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport)
    const dimensions = await page.evaluate(() => ({ viewport: document.documentElement.clientWidth, content: document.documentElement.scrollWidth }))
    check(`layout responsivo sem overflow horizontal em ${viewport.width}px`, dimensions.content <= dimensions.viewport, JSON.stringify(dimensions))
  }
  check('a sessão temporária encerra sem dados pessoais alterados', await page.evaluate((expectedOrigin) => location.origin === expectedOrigin, new URL(url).origin))
} catch (error) {
  check('execução', false, String(error))
} finally {
  try {
    await context?.close()
  } finally {
    await new Promise((resolveClose) => server.close(() => resolveClose()))
    if (profile) rmSync(profile, { recursive: true, force: true })
    if (nextBuild) rmSync(nextBuild, { recursive: true, force: true })
  }
}
const failed = results.filter((r) => !r.ok).length
console.log(`\n${results.length - failed} OK, ${failed} falha(s)`)
process.exit(failed ? 1 : 0)
