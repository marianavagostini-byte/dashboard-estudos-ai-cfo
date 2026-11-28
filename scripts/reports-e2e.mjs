/* Fluxos v3 reais pela interface em contexto Chromium isolado.
   Uso: npm run build && npm run test:reports */
import assert from 'node:assert/strict'
import { isDeepStrictEqual } from 'node:util'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { isAbsolute, join, posix, relative, resolve, sep, win32 } from 'node:path'
import { chromium } from 'playwright'
import { createBuildStaticServer, readBuildBasePath } from './e2eStaticServer.mjs'

const outputDirectory = resolve(process.env.REPORTS_E2E_DIST ?? 'dist')
assert.ok(existsSync(join(outputDirectory, 'index.html')), 'dist ausente; execute npm run build primeiro')
const root = realpathSync(outputDirectory)
const nativePath = { resolve, relative, sep, isAbsolute }

function isWithinRoot(base, candidate, pathApi) {
  const fromRoot = pathApi.relative(base, candidate)
  return fromRoot !== '..' && !fromRoot.startsWith(`..${pathApi.sep}`) && !pathApi.isAbsolute(fromRoot)
}

function resolveContainedPath(base, pathname, pathApi) {
  const candidate = pathApi.resolve(base, `.${pathname}`)
  return isWithinRoot(base, candidate, pathApi) ? candidate : undefined
}

assert.ok(resolveContainedPath('/srv/site/dist', '/index.html', posix))
assert.equal(resolveContainedPath('/srv/site/dist', '/../package.json', posix), undefined)
assert.ok(resolveContainedPath('C:\\srv\\site\\dist', '/index.html', win32))
assert.equal(resolveContainedPath('C:\\srv\\site\\dist', '/../package.json', win32), undefined)
assert.equal(resolveContainedPath('/srv/site/dist', decodeURIComponent('/%2e%2e/package.json'), posix), undefined)

const csp = readFileSync('public/_headers', 'utf8').match(/Content-Security-Policy: (.*)/)?.[1]
assert.ok(csp, 'Content-Security-Policy não encontrada em public/_headers')
const basePath = readBuildBasePath(root)
let server = null
let origin = null
let browser = null
let context = null
let page = null
const results = []
let dialogAction = 'accept'
const dialogs = []

function check(name, run) {
  return Promise.resolve()
    .then(run)
    .then((detail) => {
      results.push({ name, passed: true, detail: detail ?? '' })
      console.log(`PASS ${name}${detail ? ` — ${detail}` : ''}`)
    })
    .catch((error) => {
      results.push({ name, passed: false, detail: error instanceof Error ? error.message : String(error) })
      console.error(`FAIL ${name} — ${error instanceof Error ? error.message : String(error)}`)
      throw error
    })
}

function report(id, day, exercises, demonstrations) {
  const subtopics = [
    { id: 'web.fundamentos.http.1', title: 'métodos e semântica' },
    { id: 'web.fundamentos.http.2', title: 'status codes' },
    { id: 'web.fundamentos.http.3', title: 'headers, corpo e cache' },
  ]
  return {
    schema_version: 3,
    report_id: id,
    source: 'Gemini · teste isolado',
    session: {
      started_at: `${day}T19:00:00-03:00`,
      ended_at: `${day}T20:00:00-03:00`,
      duration_minutes: 60,
    },
    studies: [{
      subject_id: 'web.fundamentos',
      topic_id: 'web.fundamentos.http',
      subtopics: subtopics.map((subtopic) => ({ ...subtopic, coverage: day === '2026-11-15' ? 'revisado' : 'praticado' })),
      content_studied: ['Prática fictícia de métodos, códigos, cabeçalhos, corpo e cache HTTP.'],
      consolidated: [],
      difficulties: [],
      exercises: exercises.map((exercise, index) => ({
        id: `${id.slice(-3)}_exercise_${index}`,
        description: exercise.description,
        attempted: true,
        result: 'acertou',
        help_level: exercise.help,
        kind: 'exercicio',
        subtopics: [`web.fundamentos.http.${exercise.subtopic}`],
        criteria: [],
        notes: null,
      })),
      demonstrations: demonstrations.map((demonstration) => ({
        type: demonstration.type,
        description: demonstration.description,
        subtopics: [`web.fundamentos.http.${demonstration.subtopic}`],
        criteria: [],
        integrated: demonstration.integrated,
      })),
      suggested_status: 'Em andamento',
      justification: 'Relatório de teste fictício para validar a importação v3.',
    }],
    next_step: null,
    notes: [],
  }
}

const reportOne = report(
  '00000000-0000-4000-8000-000000000431',
  '2026-11-12',
  [
    { description: 'Classificar métodos HTTP e justificar idempotência.', subtopic: 1, help: 'Independente' },
    { description: 'Interpretar códigos de resposta com uma dica.', subtopic: 2, help: 'Dica leve' },
  ],
  [{
    type: 'explicacao',
    description: 'Expliquei como a semântica dos métodos determina as propriedades da requisição.',
    subtopic: 1,
    integrated: false,
  }],
)
const reportTwo = report(
  '00000000-0000-4000-8000-000000000432',
  '2026-11-15',
  [
    { description: 'Escolher políticas de cache para respostas HTTP.', subtopic: 3, help: 'Independente' },
    { description: 'Revisar a semântica dos métodos HTTP.', subtopic: 1, help: 'Independente' },
  ],
  [{
    type: 'aplicacao',
    description: 'Apliquei uma política de cache coerente e expliquei seus efeitos para respostas HTTP.',
    subtopic: 3,
    integrated: true,
  }],
)

async function submitReport(value) {
  const pasteSection = page.locator('.report-paste')
  if (!await pasteSection.evaluate((section) => section.open)) await pasteSection.locator('summary').click()
  await page.locator('#chat-session-text').fill(JSON.stringify(value))
  await page.getByRole('button', { name: 'Analisar relatório' }).click()
  await page.getByRole('heading', { name: 'Confira o resumo' }).waitFor()
}

async function trackReportFileReads(targetPage = page) {
  await targetPage.evaluate(() => {
    window.__reportFileTextDescriptor = Object.getOwnPropertyDescriptor(File.prototype, 'text')
    const original = File.prototype.text
    window.__reportFileTextCalls = 0
    File.prototype.text = function (...args) {
      window.__reportFileTextCalls += 1
      return original.apply(this, args)
    }
  })
}

async function stopTrackingReportFileReads(targetPage = page) {
  await targetPage.evaluate(() => {
    if (window.__reportFileTextDescriptor) {
      Object.defineProperty(File.prototype, 'text', window.__reportFileTextDescriptor)
    } else {
      delete File.prototype.text
    }
    delete window.__reportFileTextDescriptor
    delete window.__reportFileTextCalls
  })
}

async function getDatabaseSnapshot(targetPage = page) {
  return targetPage.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('dashboard-estudos')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const database = request.result
      const storeNames = Array.from(database.objectStoreNames).sort()
      const transaction = database.transaction(storeNames, 'readonly')
      const snapshot = { name: database.name, version: database.version, stores: {}, values: {} }
      let failed = false
      const fail = (error) => {
        if (failed) return
        failed = true
        database.close()
        reject(error)
      }
      for (const storeName of storeNames) {
        const store = transaction.objectStore(storeName)
        const keyPath = Array.isArray(store.keyPath) ? [...store.keyPath] : store.keyPath
        snapshot.stores[storeName] = {
          name: store.name,
          keyPath,
          autoIncrement: store.autoIncrement,
          indexes: Array.from(store.indexNames, (indexName) => {
            const index = store.index(indexName)
            return {
              name: index.name,
              keyPath: Array.isArray(index.keyPath) ? [...index.keyPath] : index.keyPath,
              unique: index.unique,
              multiEntry: index.multiEntry,
            }
          }).sort((left, right) => left.name.localeCompare(right.name)),
        }

        const keysRequest = store.getAllKeys()
        const valuesRequest = store.getAll()
        let keys
        let values
        let completedRequests = 0
        const collect = () => {
          completedRequests += 1
          if (completedRequests === 2) {
            snapshot.values[storeName] = values.map((value, index) => ({ key: keys[index], value }))
          }
        }
        keysRequest.onerror = () => fail(keysRequest.error)
        keysRequest.onsuccess = () => { keys = keysRequest.result; collect() }
        valuesRequest.onerror = () => fail(valuesRequest.error)
        valuesRequest.onsuccess = () => { values = valuesRequest.result; collect() }
      }
      transaction.oncomplete = () => {
        if (failed) return
        database.close()
        resolve(snapshot)
      }
      transaction.onerror = () => fail(transaction.error)
      transaction.onabort = () => fail(transaction.error ?? new Error('Snapshot IndexedDB abortado.'))
    }
  }))
}

async function getRecords(targetPage = page) {
  return (await getDatabaseSnapshot(targetPage)).values.records.map(({ value }) => value)
}

async function addSyntheticRecords(records) {
  await page.evaluate((items) => new Promise((resolve, reject) => {
    const request = indexedDB.open('dashboard-estudos')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const database = request.result
      const transaction = database.transaction('records', 'readwrite')
      const store = transaction.objectStore('records')
      for (const item of items) store.add(item)
      transaction.oncomplete = () => { database.close(); resolve() }
      transaction.onerror = () => reject(transaction.error)
      transaction.onabort = () => reject(transaction.error ?? new Error('Transação sintética abortada.'))
    }
  }), records)
}

try {
  server = createBuildStaticServer({ getRoot: () => root, basePath, contentSecurityPolicy: csp })
  await new Promise((resolveListen, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolveListen)
  })

  const address = server.address()
  assert.ok(address && typeof address === 'object')
  origin = `http://127.0.0.1:${address.port}`
  const appUrl = `${origin}${basePath}`
  browser = await chromium.launch(process.env.CHROME
    ? { executablePath: process.env.CHROME, headless: true }
    : process.env.CI
      ? { headless: true }
      : { channel: 'chrome', headless: true })
  context = await browser.newContext()
  page = await context.newPage()
  page.on('dialog', async (dialog) => {
    dialogs.push(dialog.message())
    if (dialogAction === 'dismiss') await dialog.dismiss()
    else await dialog.accept()
  })
  await context.route('**/*', (route) => {
    if (new URL(route.request().url()).origin !== origin) return route.abort()
    return route.continue()
  })

  let entrypointResponse
  page.on('response', (response) => {
    const responsePath = new URL(response.url()).pathname
    if (response.request().resourceType() === 'script' && responsePath.startsWith(`${basePath}assets/`)) {
      entrypointResponse = response
    }
  })
  await page.goto(appUrl)
  assert.ok(entrypointResponse, 'O bundle principal não foi solicitado sob o base path do build.')
  assert.equal(entrypointResponse.status(), 200)
  assert.match(entrypointResponse.headers()['content-type'] ?? '', /javascript/i)
  const missingAssetResponse = await page.request.get(`${appUrl}assets/__e2e_missing__.js`)
  assert.equal(missingAssetResponse.status(), 404)
  assert.doesNotMatch(missingAssetResponse.headers()['content-type'] ?? '', /html/i)
  await page.locator('.app-shell').waitFor()
  assert.equal(await page.locator('.sidebar-nav button').count(), 5)
  console.log(`Boot E2E: base ${basePath}; bundle JavaScript 200 com MIME correto; React montado com cinco destinos; asset ausente 404.`)
  await page.getByRole('button', { name: 'Configurações' }).waitFor()

  await check('Configurações identificam o importador Gemini v3', async () => {
    await page.getByRole('button', { name: 'Configurações' }).click()
    await page.getByRole('heading', { name: 'Registrar meus estudos' }).waitFor()
    await page.locator('.report-paste summary').click()
    assert.ok(await page.locator('#chat-session-text').isVisible())
    return 'tela de configurações e campo de JSON v3 disponíveis'
  })

  await check('Layout das configurações cabe em desktop e celular', async () => {
    for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport)
      const dimensions = await page.evaluate(() => ({
        viewport: document.documentElement.clientWidth,
        content: document.documentElement.scrollWidth,
      }))
      assert.ok(dimensions.content <= dimensions.viewport, `overflow em ${viewport.width}px: ${JSON.stringify(dimensions)}`)
      assert.ok(await page.getByRole('button', { name: 'Analisar relatório' }).isVisible())
    }
    await page.setViewportSize({ width: 1280, height: 720 })
    return 'importador visível sem rolagem horizontal em 1440px e 390px'
  })

  await check('Arquivo acima de 64 KB é rejeitado antes da leitura', async () => {
    const oversizedText = `${JSON.stringify(reportOne)}${' '.repeat(64 * 1024)}`
    assert.ok(Buffer.byteLength(oversizedText, 'utf8') > 64 * 1024)
    await trackReportFileReads()
    try {
      await page.getByLabel('Selecionar relatório de estudos').setInputFiles({
        name: 'relatorio-sintetico-grande.json',
        mimeType: 'application/json',
        buffer: Buffer.from(oversizedText),
      })
      await page.getByRole('button', { name: 'Analisar relatório' }).click()
      await page.getByRole('alert').filter({ hasText: 'limite máximo de 64 KB' }).waitFor()
      assert.equal(await page.evaluate(() => window.__reportFileTextCalls), 0)
    } finally {
      await stopTrackingReportFileReads()
    }
    return 'tamanho recusado antes de File.text()'
  })

  await check('Arquivo válido abaixo de 64 KB pode ser analisado', async () => {
    const buffer = Buffer.from(JSON.stringify(reportOne))
    assert.ok(buffer.byteLength <= 64 * 1024)
    await trackReportFileReads()
    try {
      await page.getByLabel('Selecionar relatório de estudos').setInputFiles({
        name: 'relatorio-sintetico-valido.json',
        mimeType: 'application/json',
        buffer,
      })
      await page.getByRole('button', { name: 'Analisar relatório' }).click()
      await page.getByRole('heading', { name: 'Confira o resumo' }).waitFor()
      assert.equal(await page.evaluate(() => window.__reportFileTextCalls), 1)
      assert.ok(await page.locator('.report-preview').getByText('Nenhuma alteração foi gravada durante a análise.').isVisible())
      await page.locator('.report-preview').getByRole('button', { name: 'Cancelar' }).click()
    } finally {
      await stopTrackingReportFileReads()
    }
    return 'arquivo válido lido, validado e pré-visualizado sem gravação'
  })

  await check('Cancelar prévia v3 não grava dados', async () => {
    await submitReport(reportOne)
    const preview = page.locator('.report-preview')
    assert.ok(await preview.getByText('Nenhuma alteração foi gravada durante a análise.').isVisible())
    const before = await getRecords()
    assert.equal(before.filter(({ id }) => id === `gemini-report:${reportOne.report_id}`).length, 0)
    await preview.getByRole('button', { name: 'Cancelar' }).click()
    assert.equal(await page.getByRole('heading', { name: 'Confira o resumo' }).count(), 0)
    const after = await getRecords()
    assert.equal(after.filter(({ id }) => id === `gemini-report:${reportOne.report_id}`).length, 0)
    return 'prévia apareceu e foi cancelada sem registro'
  })

  await check('Aprovar relatório v3 grava no histórico', async () => {
    await submitReport(reportOne)
    const before = await getRecords()
    assert.equal(before.filter(({ id }) => id.startsWith('gemini-report:')).length, 0)
    const preview = page.locator('.report-preview')
    const warningItems = preview.locator('.report-v3-evidence .backup-warnings li')
    const warningCount = await warningItems.count()
    assert.ok(warningCount > 0)
    const approve = preview.getByRole('button', { name: 'Registrar estudos' })
    assert.equal(await approve.isDisabled(), true)
    await preview.getByLabel('Revisei a prévia e aprovo registrar estes estudos e o progresso proposto.').check()
    await approve.click()
    await preview.getByRole('button', { name: 'Analisar outro relatório' }).waitFor()
    assert.equal(await preview.getByText('Nenhuma alteração foi gravada durante a análise.').count(), 0)
    assert.equal(await warningItems.count(), warningCount)
    await page.reload()
    await page.getByRole('button', { name: 'Configurações' }).click()
    const advanced = page.locator('.settings-collapsible').filter({ hasText: 'Integridade e histórico' })
    await advanced.locator('summary').click()
    await advanced.getByText('Relatórios e confirmações').waitFor()
    const records = await getRecords()
    assert.equal(records.filter(({ id }) => id === `gemini-report:${reportOne.report_id}`).length, 1)
    assert.equal(await page.locator('[aria-labelledby="v3-history-title"] .session-history li').filter({ hasText: reportOne.report_id }).count(), 1)
    return 'um registro v3 persistido e exibido no histórico após aprovação'
  })

  await check('Reimportação v3 do mesmo ID é idempotente', async () => {
    await submitReport(reportOne)
    const preview = page.locator('.report-preview')
    assert.equal((await getRecords()).filter(({ id }) => id === `gemini-report:${reportOne.report_id}`).length, 1)
    await preview.getByLabel('Revisei a prévia e aprovo registrar estes estudos e o progresso proposto.').check()
    await preview.getByRole('button', { name: 'Registrar estudos' }).click()
    await page.waitForFunction(() => document.querySelector('#chat-session-text')?.value === '')
    const records = await getRecords()
    assert.equal(records.filter(({ id }) => id === `gemini-report:${reportOne.report_id}`).length, 1)
    assert.equal(await page.locator('[aria-labelledby="v3-history-title"] .session-history li').filter({ hasText: reportOne.report_id }).count(), 1)
    return 'segunda aprovação mantém exatamente um relatório'
  })

  await check('Conteúdo duplicado com outro ID é recusado sem gravação', async () => {
    const duplicate = { ...reportOne, report_id: '00000000-0000-4000-8000-000000000439' }
    await page.locator('#chat-session-text').fill(JSON.stringify(duplicate))
    await page.getByRole('button', { name: 'Analisar relatório' }).click()
    await page.getByRole('alert').filter({ hasText: 'Relatório duplicado' }).waitFor()
    const records = await getRecords()
    assert.equal(records.filter(({ id }) => id.startsWith('gemini-report:')).length, 1)
    assert.equal(records.some(({ id }) => id === `gemini-report:${duplicate.report_id}`), false)
    return 'fingerprint de conteúdo duplicado bloqueia nova gravação'
  })

  await check('Evidência suficiente importada não conclui automaticamente', async () => {
    await submitReport(reportTwo)
    const preview = page.locator('.report-preview')
    assert.ok((await preview.innerText()).toLocaleLowerCase('pt-BR').includes('suficiente'))
    assert.equal(await preview.getByText('Confirmar explicitamente a conclusão deste tópico.').count(), 1)
    assert.equal(await preview.getByLabel('Confirmar explicitamente a conclusão deste tópico.').isChecked(), false)
    await preview.getByLabel('Revisei a prévia e aprovo registrar estes estudos e o progresso proposto.').check()
    await preview.getByRole('button', { name: 'Registrar estudos' }).click()
    await page.waitForFunction(() => document.querySelector('#chat-session-text')?.value === '')
    const records = await getRecords()
    assert.equal(records.some(({ id }) => id.startsWith('topic-completion:web.fundamentos.http:')), false)
    assert.equal(records.find(({ id }) => id === 'roadmap-topic:web.fundamentos.http')?.data.status, 'Em andamento')
    return 'veredito suficiente, sem confirmação nem status Concluído automático'
  })

  await check('Backup exportado restaura os dados sintéticos em perfil isolado', async () => {
    const sourceRecords = await getRecords()
    const backupPanel = page.locator('.settings-collapsible').filter({ hasText: 'Backup e restauração' })
    await backupPanel.locator('summary').click()
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      backupPanel.getByRole('button', { name: 'Exportar backup' }).click(),
    ])
    const backupPath = await download.path()
    assert.ok(backupPath)
    const backupBytes = readFileSync(backupPath)
    const backup = JSON.parse(backupBytes.toString('utf8'))
    assert.equal(backup.version, 1)
    assert.equal(backup.records.length, sourceRecords.length)
    assert.ok(backup.records.some(({ id }) => id === `gemini-report:${reportOne.report_id}`))

    const restoreContext = await browser.newContext()
    try {
      await restoreContext.route('**/*', (route) => {
        if (new URL(route.request().url()).origin !== origin) return route.abort()
        return route.continue()
      })
      const restorePage = await restoreContext.newPage()
      await restorePage.goto(appUrl)
      await restorePage.getByRole('button', { name: 'Configurações' }).click()
      const restorePanel = restorePage.locator('.settings-collapsible').filter({ hasText: 'Backup e restauração' })
      await restorePanel.locator('summary').click()
      await restorePanel.locator('#backup-file').setInputFiles({
        name: 'dashboard-estudos-sintetico.json',
        mimeType: 'application/json',
        buffer: backupBytes,
      })
      await restorePanel.getByRole('button', { name: 'Validar e ver prévia' }).click()
      await restorePanel.getByRole('heading', { name: 'Nada foi gravado ainda' }).waitFor()
      await restorePanel.getByRole('button', { name: 'Confirmar mesclagem' }).click()
      await restorePage.getByText(new RegExp(`${sourceRecords.length} registros gravados`)).waitFor()
      const restoredRecords = await getRecords(restorePage)
      const restoredIds = new Set(restoredRecords.map(({ id }) => id))
      assert.ok(sourceRecords.every(({ id }) => restoredIds.has(id)), 'todos os registros exportados devem estar restaurados')
      assert.ok(restoredRecords.some(({ id }) => id === `gemini-report:${reportOne.report_id}`))
      assert.equal(restoredIds.size, restoredRecords.length, 'a restauração não deve duplicar IDs')
    } finally {
      await restoreContext.close()
    }
    return `${sourceRecords.length} registros do backup v1 restaurados em contexto Chromium novo`
  })

  await check('Confirmação explícita pela tela de evidências atualiza estado oficial', async () => {
    await page.getByRole('button', { name: 'Roadmap' }).click()
    await page.getByLabel('Buscar matéria, tópico ou subtópico').fill('HTTP')
    await page.locator('.catalog-topic-title').filter({ hasText: /^HTTP$/ }).click()
    const detail = page.locator('.catalog-topic-detail')
    await detail.getByRole('heading', { name: 'HTTP' }).waitFor()
    assert.ok(await detail.getByRole('heading', { name: 'Evidências do tópico · somente leitura' }).isVisible())
    assert.ok((await detail.innerText()).includes('Veredito: Suficiente'))
    assert.ok((await detail.getByRole('status').innerText()).includes('Status atual: Em andamento'))
    await detail.getByRole('button', { name: 'Revisar conclusão' }).click()
    const completionPreview = detail.getByLabel('Prévia de conclusão')
    await completionPreview.waitFor()
    assert.ok((await completionPreview.innerText()).includes('conclusão liberada'))
    assert.equal(await completionPreview.getByRole('button', { name: 'Confirmar conclusão' }).isDisabled(), true)
    await completionPreview.getByLabel('Li o veredito e confirmo concluir este tópico.').check()
    await completionPreview.getByRole('button', { name: 'Confirmar conclusão' }).click()
    await page.getByText('Status atual: Concluído.').waitFor()
    const records = await getRecords()
    assert.equal(records.filter(({ id }) => id.startsWith('topic-completion:web.fundamentos.http:')).length, 1)
    assert.equal(records.find(({ id }) => id === 'roadmap-topic:web.fundamentos.http')?.data.status, 'Concluído')
    return 'prévia sem escrita, aprovação explícita e status oficial concluído'
  })

  await check('Conclusão manual não cria evidências nem confirmações', async () => {
    await page.getByLabel('Buscar matéria, tópico ou subtópico').fill('Linguagem e valores')
    await page.locator('.catalog-topic-title').filter({ hasText: /^Linguagem e valores$/ }).click()
    dialogAction = 'accept'
    await page.locator('.topic-status-actions').getByRole('button', { name: 'Concluído', exact: true }).click()
    await page.getByText('Status atual: Concluído.').waitFor()
    assert.ok(dialogs.at(-1)?.includes('Conclusão manual'))
    assert.ok((await page.locator('.evidence-panel').innerText()).includes('Nenhuma evidência importada para este tópico.'))
    const records = await getRecords()
    assert.equal(records.find(({ id }) => id === 'roadmap-topic:web.javascript.basico')?.data.status, 'Concluído')
    assert.equal(records.some(({ id }) => id.startsWith('topic-completion:web.javascript.basico:')), false)
    assert.equal(records.some(({ id }) => id.startsWith('gemini-report:') && JSON.parse(records.find((record) => record.id === id).data.topicIds).includes('web.javascript.basico')), false)
    return 'status manual concluído sem evidências/registro de confirmação v3'
  })

  await check('Rebaixamento cancelado preserva conclusão; aprovado exige confirmação', async () => {
    const actions = page.locator('.topic-status-actions')
    dialogAction = 'dismiss'
    await actions.getByRole('button', { name: 'Em andamento', exact: true }).click()
    await page.getByText('Status atual: Concluído.').waitFor()
    assert.ok(dialogs.at(-1)?.includes('rebaixando'))
    dialogAction = 'accept'
    await actions.getByRole('button', { name: 'Em andamento', exact: true }).click()
    await page.getByText('Status atual: Em andamento.').waitFor()
    assert.ok(dialogs.at(-1)?.includes('rebaixando'))
    return 'cancelamento preserva o estado; rebaixamento ocorre somente após aceite'
  })

  await check('Painel exibe conflitos de sincronização sem reparo automático', async () => {
    const timestamp = '2026-11-18T20:00:00.000Z'
    const conflictRecords = [
      {
        id: 'roadmap-topic:dados.fundamentos.modelagem',
        type: 'roadmapStage',
        title: 'Modelagem de dados',
        data: { topicId: 'dados.fundamentos.modelagem', phaseId: 'dados', subjectId: 'dados.fundamentos', status: 'Concluído', statusHistory: JSON.stringify([{ status: 'Concluído', at: timestamp }]) },
        createdAt: timestamp, updatedAt: timestamp,
      },
      ...[
        ['dados.fundamentos.transacoes', 'Transações e concorrência', 'dados', 'dados.fundamentos'],
        ['web.vite.dev-server', 'Servidor de desenvolvimento e HMR', 'web', 'web.vite'],
      ].flatMap(([topicId, title, phaseId, subjectId], index) => {
        const confirmationId = `topic-completion:${topicId}:synthetic-${index + 1}`
        return [
          {
            id: confirmationId,
            type: 'session',
            title: `Confirmação sintética ${index + 1}`,
            data: {
              kind: 'topicCompletionConfirmation', schemaVersion: '1', topicId,
              confirmedAt: timestamp, confirmedByUser: 'true', evaluatorVersion: 'e2e',
              criteriaSetId: 'synthetic-e2e', completionDate: '2026-11-18',
            },
            createdAt: timestamp, updatedAt: timestamp,
          },
          {
            id: `roadmap-topic:${topicId}`,
            type: 'roadmapStage',
            title,
            data: {
              topicId, phaseId, subjectId, status: 'Em andamento',
              statusHistory: JSON.stringify([{ status: 'Em andamento', at: timestamp }]),
              completionConfirmationId: confirmationId,
            },
            createdAt: timestamp, updatedAt: timestamp,
          },
        ]
      }),
    ]
    assert.equal((await getRecords()).some(({ id }) => conflictRecords.some((item) => item.id === id)), false)
    await addSyntheticRecords(conflictRecords)
    await page.reload()
    await page.getByRole('button', { name: 'Configurações' }).click()
    const advanced = page.locator('.settings-collapsible').filter({ hasText: 'Integridade e histórico' })
    await advanced.locator('summary').click()
    const panel = page.locator('[aria-labelledby="completion-conflicts-title"]')
    await panel.getByText('Transações e concorrência').waitFor()
    await panel.getByText('Servidor de desenvolvimento e HMR').waitFor()
    assert.ok((await panel.innerText()).includes('2'))
    return 'dois conflitos sintéticos visíveis no IndexedDB isolado'
  })

  await check('Restaurar conclusão exige prévia, aprovação e pré-requisito atual', async () => {
    const before = await getRecords()
    const topicId = 'dados.fundamentos.transacoes'
    const confirmationId = 'topic-completion:dados.fundamentos.transacoes:synthetic-1'
    const beforeTopic = before.find(({ id }) => id === `roadmap-topic:${topicId}`)
    const historyBefore = JSON.parse(beforeTopic.data.statusHistory)
    const conflictRow = page.locator('[aria-labelledby="completion-conflicts-title"] li').filter({ hasText: 'Transações e concorrência' })
    await conflictRow.getByRole('button', { name: 'Restaurar conclusão' }).click()
    const preview = page.getByLabel('Prévia do reparo')
    await preview.waitFor()
    assert.ok((await preview.innerText()).includes('restaurar conclusão'))
    const duringPreview = await getRecords()
    assert.equal(duringPreview.find(({ id }) => id === `roadmap-topic:${topicId}`).data.status, 'Em andamento')
    assert.equal(duringPreview.some(({ id }) => id.startsWith('topic-completion-repair:')), false)
    assert.equal(await preview.getByRole('button', { name: 'Confirmar reparo' }).isDisabled(), true)
    await preview.getByLabel('Li a prévia e aprovo esta decisão de reparo.').check()
    await preview.getByRole('button', { name: 'Confirmar reparo' }).click()
    await page.waitForFunction(() =>
      document.querySelector('[aria-labelledby="completion-conflicts-title"] .section-heading strong')?.textContent?.trim() === '1',
    )
    const after = await getRecords()
    const afterTopic = after.find(({ id }) => id === `roadmap-topic:${topicId}`)
    assert.equal(afterTopic.data.status, 'Concluído')
    assert.equal(JSON.parse(afterTopic.data.statusHistory).length, historyBefore.length + 1)
    assert.ok(after.some(({ id }) => id === confirmationId))
    assert.ok(after.some(({ id, data }) => id.startsWith('topic-completion-repair:') && data.topicId === topicId && data.decision === 'restaurar_conclusao'))
    return 'pré-requisito concluído, prévia sem escrita, decisão gravada e confirmação preservada'
  })

  await check('Manter status atual registra decisão imutável e remove conflito pendente', async () => {
    const topicId = 'web.vite.dev-server'
    const confirmationId = 'topic-completion:web.vite.dev-server:synthetic-2'
    const panel = page.locator('[aria-labelledby="completion-conflicts-title"]')
    await panel.getByText('Servidor de desenvolvimento e HMR').waitFor()
    const conflictRow = panel.locator('li').filter({ hasText: 'Servidor de desenvolvimento e HMR' })
    await conflictRow.getByRole('button', { name: 'Manter status atual' }).click()
    const preview = page.getByLabel('Prévia do reparo')
    await preview.waitFor()
    assert.ok((await preview.innerText()).includes('manter status atual'))
    await preview.getByLabel('Li a prévia e aprovo esta decisão de reparo.').check()
    await preview.getByRole('button', { name: 'Confirmar reparo' }).click()
    const after = await getRecords()
    assert.equal(after.find(({ id }) => id === `roadmap-topic:${topicId}`).data.status, 'Em andamento')
    assert.ok(after.some(({ id }) => id === confirmationId))
    assert.ok(after.some(({ id, data }) => id.startsWith('topic-completion-repair:') && data.topicId === topicId && data.decision === 'manter_status_atual'))
    await page.waitForFunction(() =>
      document.querySelector('[aria-labelledby="completion-conflicts-title"] .section-heading strong')?.textContent?.trim() === '0',
    )
    return 'status mantido; confirmação e decisão preservadas; painel sem pendências'
  })

  await check('Relatórios adulterados ficam preservados e identificados, sem virar evidência', async () => {
    const reportIds = [reportOne.report_id, reportTwo.report_id]
    await page.evaluate((ids) => new Promise((resolve, reject) => {
      const request = indexedDB.open('dashboard-estudos')
      request.onerror = () => reject(request.error)
      request.onsuccess = () => {
        const database = request.result
        const transaction = database.transaction('records', 'readwrite')
        const store = transaction.objectStore('records')
        for (const id of ids) {
          const get = store.get(`gemini-report:${id}`)
          get.onerror = () => reject(get.error)
          get.onsuccess = () => {
            if (!get.result) {
              transaction.abort()
              reject(new Error(`Relatório sintético ausente: ${id}`))
              return
            }
            get.result.data.fingerprint = '0'.repeat(64)
            store.put(get.result)
          }
        }
        transaction.oncomplete = () => { database.close(); resolve() }
        transaction.onerror = () => reject(transaction.error)
        transaction.onabort = () => reject(transaction.error ?? new Error('Adulteração sintética abortada.'))
      }
    }), reportIds)
    await page.reload()
    const diagnostics = page.locator('details.data-details')
    await diagnostics.locator('summary').first().click()
    await diagnostics.getByText(/Relatórios v3 inválidos preservados/).waitFor()
    await page.getByRole('button', { name: 'Configurações' }).click()
    const advanced = page.locator('.settings-collapsible').filter({ hasText: 'Integridade e histórico' })
    await advanced.locator('summary').click()
    const history = page.locator('[aria-labelledby="v3-history-title"]')
    await history.getByText('Registro v3 inválido — preservado e não usado como evidência.').first().waitFor()
    assert.equal(await history.getByText('Registro v3 inválido — preservado e não usado como evidência.').count(), 2)
    assert.equal((await getRecords()).filter(({ id }) => reportIds.some((reportId) => id === `gemini-report:${reportId}`)).length, 2)
    await page.getByRole('button', { name: 'Roadmap' }).click()
    await page.getByLabel('Buscar matéria, tópico ou subtópico').fill('HTTP')
    await page.locator('.catalog-topic-title').filter({ hasText: /^HTTP$/ }).click()
    assert.ok(await page.locator('.evidence-panel').getByText('Nenhuma evidência importada para este tópico.').isVisible())
    return 'dois registros preservados e rotulados; fingerprints divergentes não contam como evidência'
  })

  const globalReport = report(
    '00000000-0000-4000-8000-000000000530',
    '2026-11-20',
    [
      { description: 'Classificar metodos HTTP em arquivo sintetico.', subtopic: 1, help: 'Independente' },
      { description: 'Interpretar respostas HTTP em arquivo sintetico.', subtopic: 2, help: 'Dica leve' },
    ],
    [{ type: 'explicacao', description: 'Expliquei metodos HTTP em cenario de teste ficticio.', subtopic: 1, integrated: false }],
  )
  const staleReport = report(
    '00000000-0000-4000-8000-000000000531',
    '2026-11-21',
    [{ description: 'Descrever cabecalhos HTTP em arquivo sintetico.', subtopic: 3, help: 'Independente' }],
    [{ type: 'explicacao', description: 'Descrevi cabecalhos HTTP em cenario de teste ficticio.', subtopic: 3, integrated: false }],
  )
  const failingReport = report(
    '00000000-0000-4000-8000-000000000532',
    '2026-11-22',
    [{ description: 'Revisar cache HTTP em arquivo sintetico.', subtopic: 3, help: 'Independente' }],
    [{ type: 'explicacao', description: 'Expliquei cache HTTP em cenario de teste ficticio.', subtopic: 3, integrated: false }],
  )

  async function withGlobalPage(run) {
    const isolatedContext = await browser.newContext()
    try {
      await isolatedContext.route('**/*', (route) => {
        if (new URL(route.request().url()).origin !== origin) return route.abort()
        return route.continue()
      })
      const isolatedPage = await isolatedContext.newPage()
      await isolatedPage.goto(appUrl)
      await isolatedPage.getByRole('button', { name: 'Configura\u00e7\u00f5es' }).waitFor()
      await isolatedPage.locator('.loading-state').waitFor({ state: 'detached' })
      return await run(isolatedPage)
    } finally {
      await isolatedContext.close()
    }
  }

  async function selectGlobalReport(targetPage, value, name = 'relatorio-global-sintetico.json') {
    await targetPage.locator('#report-import-file').setInputFiles({
      name,
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(value)),
    })
    return targetPage.getByRole('dialog')
  }

  async function approveGlobalReport(targetPage, value) {
    const dialog = await selectGlobalReport(targetPage, value)
    await dialog.getByRole('button', { name: 'Confirmar importa\u00e7\u00e3o' }).click()
    await dialog.getByText('Relat\u00f3rio importado com sucesso.').waitFor()
    await dialog.getByRole('button', { name: 'Fechar' }).click()
  }

  function assertNoDatabaseChanges(before, after) {
    assert.deepEqual(after, before, 'nenhuma store ou metadado do IndexedDB deveria mudar')
  }

  function assertExpectedGlobalImportDelta(before, after, value) {
    assert.equal(after.name, before.name)
    assert.equal(after.version, before.version)
    assert.deepEqual(after.stores, before.stores, 'estrutura de stores e índices deve permanecer igual')
    assert.deepEqual(Object.keys(after.values).sort(), Object.keys(before.values).sort(), 'as stores existentes devem permanecer iguais')

    for (const storeName of Object.keys(before.values)) {
      if (storeName !== 'records') {
        assert.deepEqual(after.values[storeName], before.values[storeName], `a store ${storeName} não deveria mudar`)
      }
    }

    assert.ok(before.stores.records?.keyPath === 'id', 'a store records deve usar sua chave contratada')
    const beforeRecords = new Map(before.values.records.map(({ key, value: record }) => [key, record]))
    const afterRecords = new Map(after.values.records.map(({ key, value: record }) => [key, record]))
    const changedIds = [...new Set([...beforeRecords.keys(), ...afterRecords.keys()])]
      .filter((id) => !isDeepStrictEqual(beforeRecords.get(id), afterRecords.get(id)))
      .sort()
    assert.deepEqual(changedIds, [
      `gemini-report:${value.report_id}`,
      `roadmap-topic:${value.studies[0].topic_id}`,
    ].sort(), 'somente o relatório e o status do tópico previsto podem mudar')
    assert.equal(afterRecords.get(`gemini-report:${value.report_id}`)?.type, 'session')
    assert.equal(afterRecords.get(`roadmap-topic:${value.studies[0].topic_id}`)?.data.status, 'Em andamento')
  }

  const globalScenarios = [
    {
      name: 'Importador global: arquivo acima de 64 KB rejeitado antes da leitura',
      run: (targetPage) => check('Importador global: arquivo acima de 64 KB rejeitado antes da leitura', async () => {
        const before = await getDatabaseSnapshot(targetPage)
        const oversized = Buffer.from(JSON.stringify(globalReport))
        const padded = Buffer.concat([oversized, Buffer.alloc(64 * 1024 + 1, 32)])
        assert.ok(padded.byteLength > 64 * 1024)
        await trackReportFileReads(targetPage)
        try {
          await targetPage.locator('#report-import-file').setInputFiles({
            name: 'relatorio-global-grande-sintetico.json',
            mimeType: 'application/json',
            buffer: padded,
          })
          const dialog = targetPage.getByRole('dialog')
          await dialog.getByRole('list').getByText(/limite m.ximo de 64 KB/i).waitFor()
          assert.equal(await targetPage.evaluate(() => window.__reportFileTextCalls), 0)
          assertNoDatabaseChanges(before, await getDatabaseSnapshot(targetPage))
          await dialog.getByRole('button', { name: 'Cancelar' }).click()
        } finally {
          await stopTrackingReportFileReads(targetPage)
        }
        return 'arquivo maior que 64 KiB rejeitado sem chamar File.text() nem alterar o banco'
      }),
    },
    {
      name: 'Importador global: selecao valida prepara previa sem gravar',
      run: (targetPage) => check('Importador global: selecao valida prepara previa sem gravar', async () => {
        const before = await getDatabaseSnapshot(targetPage)
        const dialog = await selectGlobalReport(targetPage, globalReport)
        await dialog.getByRole('button', { name: 'Confirmar importa\u00e7\u00e3o' }).waitFor()
        assert.ok((await dialog.innerText()).includes('Revise o plano antes'))
        assertNoDatabaseChanges(before, await getDatabaseSnapshot(targetPage))
        return 'JSON valido gerou previa confirmavel sem alterar qualquer store'
      }),
    },
    {
      name: 'Importador global: previa somente leitura',
      run: (targetPage) => check('Importador global: previa somente leitura', async () => {
        const before = await getDatabaseSnapshot(targetPage)
        const dialog = await selectGlobalReport(targetPage, staleReport)
        await dialog.getByRole('button', { name: 'Confirmar importa\u00e7\u00e3o' }).waitFor()
        assertNoDatabaseChanges(before, await getDatabaseSnapshot(targetPage))
        await dialog.getByRole('button', { name: 'Cancelar' }).click()
        return 'snapshot integral permaneceu idêntico após preparar a previa'
      }),
    },
    {
      name: 'Importador global: cancelamento sem gravacao',
      run: (targetPage) => check('Importador global: cancelamento sem gravacao', async () => {
        const before = await getDatabaseSnapshot(targetPage)
        const dialog = await selectGlobalReport(targetPage, globalReport)
        await dialog.getByRole('button', { name: 'Confirmar importa\u00e7\u00e3o' }).waitFor()
        assertNoDatabaseChanges(before, await getDatabaseSnapshot(targetPage))
        await dialog.getByRole('button', { name: 'Cancelar' }).click()
        assert.equal(await targetPage.getByRole('dialog').count(), 0)
        assertNoDatabaseChanges(before, await getDatabaseSnapshot(targetPage))
        return 'nenhum registro mudou antes ou depois do cancelamento'
      }),
    },
    {
      name: 'Importador global: JSON invalido nao grava',
      run: (targetPage) => check('Importador global: JSON invalido nao grava', async () => {
        const before = await getDatabaseSnapshot(targetPage)
        await targetPage.locator('#report-import-file').setInputFiles({
          name: 'relatorio-global-invalido.json',
          mimeType: 'application/json',
          buffer: Buffer.from('{ JSON invalido'),
        })
        const dialog = targetPage.getByRole('dialog')
        await dialog.getByRole('list').getByText(/JSON/i).waitFor()
        assertNoDatabaseChanges(before, await getDatabaseSnapshot(targetPage))
        await dialog.getByRole('button', { name: 'Cancelar' }).click()
        assertNoDatabaseChanges(before, await getDatabaseSnapshot(targetPage))
        return 'erro de parsing sem alteração em qualquer store'
      }),
    },
    {
      name: 'Importador global: aprovacao explicita grava delta esperado',
      run: (targetPage) => check('Importador global: aprovacao explicita grava delta esperado', async () => {
        const before = await getDatabaseSnapshot(targetPage)
        const dialog = await selectGlobalReport(targetPage, globalReport)
        assertNoDatabaseChanges(before, await getDatabaseSnapshot(targetPage))
        await dialog.getByRole('button', { name: 'Confirmar importa\u00e7\u00e3o' }).click()
        await dialog.getByText('Relat\u00f3rio importado com sucesso.').waitFor()
        assertExpectedGlobalImportDelta(before, await getDatabaseSnapshot(targetPage), globalReport)
        return 'aprovacao gravou somente o relatório e o status esperado do tópico'
      }),
    },
    {
      name: 'Importador global: interface atualizada apos sucesso',
      run: (targetPage) => check('Importador global: interface atualizada apos sucesso', async () => {
        const dialog = await selectGlobalReport(targetPage, globalReport)
        await dialog.getByRole('button', { name: 'Confirmar importa\u00e7\u00e3o' }).click()
        await dialog.getByText('Relat\u00f3rio importado com sucesso.').waitFor()
        await dialog.getByRole('button', { name: 'Fechar' }).click()
        await targetPage.getByRole('button', { name: 'Configura\u00e7\u00f5es' }).click()
        const historyPanel = targetPage.locator('.settings-collapsible').filter({ hasText: 'Integridade e hist\u00f3rico' })
        await historyPanel.locator('summary').click()
        await historyPanel.getByText(globalReport.report_id).waitFor()
        return 'histórico da interface mostra o relatório sem recarga'
      }),
    },
    {
      name: 'Importador global: falha de atualizacao nao desfaz gravacao e permite recuperacao',
      run: (targetPage) => check('Importador global: falha de atualizacao nao desfaz gravacao e permite recuperacao', async () => {
        const before = await getDatabaseSnapshot(targetPage)
        const dialog = await selectGlobalReport(targetPage, staleReport)
        const confirmationButton = dialog.getByRole('button', { name: 'Confirmar importa\u00e7\u00e3o' })
        await dialog.getByText('Revise o plano antes de confirmar a importa\u00e7\u00e3o.').waitFor()
        await confirmationButton.waitFor({ state: 'visible' })
        assert.equal(await confirmationButton.isEnabled(), true, 'a pr\u00e9via deve estar pronta antes da falha sint\u00e9tica')
        await targetPage.evaluate(() => {
          const originalGetAll = IDBObjectStore.prototype.getAll
          window.__restoreReportImportGetAll = () => { IDBObjectStore.prototype.getAll = originalGetAll }
          IDBObjectStore.prototype.getAll = function (...args) {
            if (this.name === 'records' && this.transaction.mode === 'readonly') {
              throw new Error('Falha sintética ao atualizar após gravação')
            }
            return originalGetAll.apply(this, args)
          }
        })
        await confirmationButton.click()
        await dialog.getByText('Relat\u00f3rio importado com sucesso.').waitFor()
        const updateAlert = targetPage.getByRole('alert').filter({ hasText: 'Relatório salvo; atualização pendente' })
        await updateAlert.getByText(/Importa\u00e7\u00e3o gravada com sucesso/).waitFor()
        await targetPage.evaluate(() => window.__restoreReportImportGetAll())
        const afterCommit = await getDatabaseSnapshot(targetPage)
        assertExpectedGlobalImportDelta(before, afterCommit, staleReport)
        assert.equal(afterCommit.values.records.filter(({ key }) => key === `gemini-report:${staleReport.report_id}`).length, 1)
        await dialog.getByRole('button', { name: 'Fechar' }).click()
        await updateAlert.getByRole('button', { name: 'Atualizar interface' }).click()
        await updateAlert.waitFor({ state: 'detached' })
        assert.equal((await getDatabaseSnapshot(targetPage)).values.records.filter(({ key }) => key === `gemini-report:${staleReport.report_id}`).length, 1)
        return 'gravação confirmada permaneceu como sucesso; atualização recuperada sem repetir importação'
      }),
    },
    {
      name: 'Importador global: mesmo ID e duplicado de forma idempotente',
      run: (targetPage) => check('Importador global: mesmo ID e duplicado de forma idempotente', async () => {
        await approveGlobalReport(targetPage, globalReport)
        const before = await getDatabaseSnapshot(targetPage)
        const dialog = await selectGlobalReport(targetPage, globalReport, 'relatorio-global-repetido.json')
        await dialog.getByText('Este relat\u00f3rio j\u00e1 consta no hist\u00f3rico.').waitFor()
        assert.equal(await dialog.getByRole('button', { name: 'Confirmar importa\u00e7\u00e3o' }).count(), 0)
        assertNoDatabaseChanges(before, await getDatabaseSnapshot(targetPage))
        return 'preparação isolada importou uma vez; repetição idêntica não mudou o banco'
      }),
    },
    {
      name: 'Importador global: mesmo conteudo com outro ID e recusado',
      run: (targetPage) => check('Importador global: mesmo conteudo com outro ID e recusado', async () => {
        await approveGlobalReport(targetPage, globalReport)
        const before = await getDatabaseSnapshot(targetPage)
        const duplicate = { ...globalReport, report_id: '00000000-0000-4000-8000-000000000533' }
        const dialog = await selectGlobalReport(targetPage, duplicate, 'relatorio-global-duplicado.json')
        await dialog.getByRole('list').getByText(/Relat\u00f3rio duplicado/).waitFor()
        assertNoDatabaseChanges(before, await getDatabaseSnapshot(targetPage))
        return 'duplicidade preparada neste contexto e rejeitada sem mudança de store'
      }),
    },
    {
      name: 'Importador global: token desatualizado nao grava',
      run: (targetPage) => check('Importador global: token desatualizado nao grava', async () => {
        const dialog = await selectGlobalReport(targetPage, staleReport)
        const beforeExternalChange = await getDatabaseSnapshot(targetPage)
        const topicId = 'web.fundamentos.http'
        await targetPage.evaluate((id) => new Promise((resolve, reject) => {
          const request = indexedDB.open('dashboard-estudos')
          request.onerror = () => reject(request.error)
          request.onsuccess = () => {
            const database = request.result
            const transaction = database.transaction('records', 'readwrite')
            transaction.objectStore('records').put({
              id: `roadmap-topic:${id}`,
              type: 'roadmapStage',
              title: 'Registro sintetico do teste de token',
              data: { topicId: id, status: 'Em andamento' },
              createdAt: '2026-11-27T12:00:00.000Z',
              updatedAt: '2026-11-27T12:00:00.000Z',
            })
            transaction.oncomplete = () => { database.close(); resolve() }
            transaction.onerror = () => reject(transaction.error)
          }
        }), topicId)
        const afterExternalChange = await getDatabaseSnapshot(targetPage)
        assert.notDeepEqual(afterExternalChange, beforeExternalChange, 'a fixture deve invalidar o token')
        await dialog.getByRole('button', { name: 'Confirmar importa\u00e7\u00e3o' }).click()
        await dialog.getByRole('list').getByText(/Os dados mudaram desde a pr\u00e9via/).waitFor()
        assertNoDatabaseChanges(afterExternalChange, await getDatabaseSnapshot(targetPage))
        return 'somente a alteração sintética invalidou o token; a confirmação não gravou'
      }),
    },
    {
      name: 'Importador global: excecao sincrona de persistencia aborta sem alteracao',
      run: (targetPage) => check('Importador global: excecao sincrona de persistencia aborta sem alteracao', async () => {
        const dialog = await selectGlobalReport(targetPage, failingReport)
        const before = await getDatabaseSnapshot(targetPage)
        await targetPage.evaluate(() => {
          const originalAdd = IDBObjectStore.prototype.add
          IDBObjectStore.prototype.add = function (value, key) {
            if (value?.id?.startsWith('gemini-report:')) throw new Error('Falha sintetica de persistencia')
            return originalAdd.call(this, value, key)
          }
        })
        await dialog.getByRole('button', { name: 'Confirmar importa\u00e7\u00e3o' }).click()
        await dialog.getByRole('list').getByText('Falha sintetica de persistencia').waitFor()
        assertNoDatabaseChanges(before, await getDatabaseSnapshot(targetPage))
        return 'exceção síncrona exibida e snapshot integral preservado'
      }),
    },
    {
      name: 'Importador global: aborto transacional desfaz gravacoes enfileiradas',
      run: (targetPage) => check('Importador global: aborto transacional desfaz gravacoes enfileiradas', async () => {
        const dialog = await selectGlobalReport(targetPage, failingReport)
        const before = await getDatabaseSnapshot(targetPage)
        await targetPage.evaluate(() => {
          window.__globalImportRequestErrorObserved = false
          window.__globalImportTransactionAbortObserved = false
          const originalAdd = IDBObjectStore.prototype.add
          IDBObjectStore.prototype.add = function (value, key) {
            const request = originalAdd.call(this, value, key)
            if (value?.id?.startsWith('gemini-report:')) {
              const transaction = this.transaction
              request.addEventListener('error', () => { window.__globalImportRequestErrorObserved = request.error?.name ?? true }, { once: true })
              transaction.addEventListener('abort', () => { window.__globalImportTransactionAbortObserved = true }, { once: true })
              queueMicrotask(() => transaction.abort())
            }
            return request
          }
        })
        await dialog.getByRole('button', { name: 'Confirmar importa\u00e7\u00e3o' }).click()
        await dialog.getByRole('list').getByText(/AbortError|abort|Falha/i).waitFor()
        assertNoDatabaseChanges(before, await getDatabaseSnapshot(targetPage))
        const failureSignals = await targetPage.evaluate(() => ({
          requestError: window.__globalImportRequestErrorObserved,
          transactionAborted: window.__globalImportTransactionAbortObserved,
        }))
        assert.equal(failureSignals.requestError, 'AbortError')
        assert.equal(failureSignals.transactionAborted, true)
        return 'aborto nativo após enfileirar gravações não deixou escrita parcial'
      }),
    },
  ]

  const globalScenariosInRunOrder = process.env.REPORTS_E2E_GLOBAL_ORDER === 'reverse'
    ? [...globalScenarios].reverse()
    : globalScenarios
  for (const scenario of globalScenariosInRunOrder) {
    await withGlobalPage((targetPage) => scenario.run(targetPage))
  }

} catch (error) {
  console.error(`E2E interrompido: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
} finally {
  try {
    await context?.close()
  } finally {
    try {
      await browser?.close()
    } finally {
      if (server?.listening) {
        await new Promise((resolveClose, reject) => server.close((error) => error ? reject(error) : resolveClose()))
      }
    }
  }
}
const failed = results.filter(({ passed }) => !passed)
console.log(`\nRelatórios E2E: ${results.length - failed.length} aprovados, ${failed.length} falhas.`)
