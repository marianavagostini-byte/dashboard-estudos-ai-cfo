/* Fluxos v3 reais pela interface em contexto Chromium isolado.
   Uso: npm run build && npm run test:reports */
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { chromium } from 'playwright'

const root = resolve('dist')
assert.ok(existsSync(join(root, 'index.html')), 'dist ausente; execute npm run build primeiro')
const types = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
}
const csp = readFileSync('public/_headers', 'utf8').match(/Content-Security-Policy: (.*)/)?.[1]
assert.ok(csp, 'Content-Security-Policy não encontrada em public/_headers')
const server = createServer((request, response) => {
  const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname)
  let file = resolve(root, `.${pathname}`)
  if (!file.startsWith(`${root}\\`) && file !== root) {
    response.writeHead(400).end()
    return
  }
  if (!existsSync(file) || statSync(file).isDirectory()) file = join(root, 'index.html')
  response.writeHead(200, {
    'content-type': types[extname(file)] ?? 'application/octet-stream',
    'cache-control': 'no-cache',
    'content-security-policy': csp,
  })
  response.end(readFileSync(file))
})
await new Promise((resolveListen, reject) => {
  server.once('error', reject)
  server.listen(0, '127.0.0.1', resolveListen)
})

const address = server.address()
assert.ok(address && typeof address === 'object')
const origin = `http://127.0.0.1:${address.port}`
const browser = await chromium.launch(process.env.CHROME
  ? { executablePath: process.env.CHROME, headless: true }
  : { channel: 'chrome', headless: true })
const context = await browser.newContext()
const results = []
const page = await context.newPage()
let dialogAction = 'accept'
const dialogs = []
page.on('dialog', async (dialog) => {
  dialogs.push(dialog.message())
  if (dialogAction === 'dismiss') await dialog.dismiss()
  else await dialog.accept()
})
await context.route('**/*', (route) => {
  if (new URL(route.request().url()).origin !== origin) return route.abort()
  return route.continue()
})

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
  await page.locator('#chat-session-text').fill(JSON.stringify(value))
  await page.getByRole('button', { name: 'Validar e registrar sessão' }).click()
  await page.getByRole('heading', { name: 'Revisar evidências do Gemini' }).waitFor()
}

async function getRecords() {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('dashboard-estudos')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const database = request.result
      const transaction = database.transaction('records', 'readonly')
      const recordsRequest = transaction.objectStore('records').getAll()
      recordsRequest.onerror = () => reject(recordsRequest.error)
      recordsRequest.onsuccess = () => resolve(recordsRequest.result)
      transaction.oncomplete = () => database.close()
    }
  }))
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
  await page.goto(`${origin}/`)
  await page.getByRole('button', { name: 'Configurações' }).waitFor()

  await check('Configurações identificam o importador Gemini v3', async () => {
    await page.getByRole('button', { name: 'Configurações' }).click()
    await page.getByRole('heading', { name: 'Registrar sessão do ChatGPT ou relatório Gemini' }).waitFor()
    assert.ok(await page.locator('#chat-session-text').isVisible())
    return 'tela de configurações e campo de JSON v3 disponíveis'
  })

  await check('Cancelar prévia v3 não grava dados', async () => {
    await submitReport(reportOne)
    const preview = page.locator('[aria-labelledby="study-report-preview-title"]')
    assert.ok(await preview.getByText('Nenhuma alteração foi gravada.').isVisible())
    const before = await getRecords()
    assert.equal(before.filter(({ id }) => id === `gemini-report:${reportOne.report_id}`).length, 0)
    await preview.getByRole('button', { name: 'Cancelar prévia' }).click()
    assert.equal(await page.getByRole('heading', { name: 'Revisar evidências do Gemini' }).count(), 0)
    const after = await getRecords()
    assert.equal(after.filter(({ id }) => id === `gemini-report:${reportOne.report_id}`).length, 0)
    return 'prévia apareceu e foi cancelada sem registro'
  })

  await check('Aprovar relatório v3 grava no histórico', async () => {
    await submitReport(reportOne)
    const before = await getRecords()
    assert.equal(before.filter(({ id }) => id.startsWith('gemini-report:')).length, 0)
    const preview = page.locator('[aria-labelledby="study-report-preview-title"]')
    const approve = preview.getByRole('button', { name: 'Aprovar e registrar relatório' })
    assert.equal(await approve.isDisabled(), true)
    await preview.getByLabel('Li a prévia e aprovo registrar o relatório e qualquer conclusão marcada acima.').check()
    await approve.click()
    await page.getByText('Relatórios e confirmações').waitFor()
    const records = await getRecords()
    assert.equal(records.filter(({ id }) => id === `gemini-report:${reportOne.report_id}`).length, 1)
    assert.equal(await page.locator('.session-history li').filter({ hasText: reportOne.report_id }).count(), 1)
    return 'um registro v3 persistido e exibido no histórico após aprovação'
  })

  await check('Reimportação v3 do mesmo ID é idempotente', async () => {
    await submitReport(reportOne)
    const preview = page.locator('[aria-labelledby="study-report-preview-title"]')
    assert.equal((await getRecords()).filter(({ id }) => id === `gemini-report:${reportOne.report_id}`).length, 1)
    await preview.getByLabel('Li a prévia e aprovo registrar o relatório e qualquer conclusão marcada acima.').check()
    await preview.getByRole('button', { name: 'Aprovar e registrar relatório' }).click()
    await page.waitForFunction(() => document.querySelector('#chat-session-text')?.value === '')
    const records = await getRecords()
    assert.equal(records.filter(({ id }) => id === `gemini-report:${reportOne.report_id}`).length, 1)
    assert.equal(await page.locator('.session-history li').filter({ hasText: reportOne.report_id }).count(), 1)
    return 'segunda aprovação mantém exatamente um relatório'
  })

  await check('Evidência suficiente importada não conclui automaticamente', async () => {
    await submitReport(reportTwo)
    const preview = page.locator('[aria-labelledby="study-report-preview-title"]')
    assert.ok((await preview.innerText()).toLocaleLowerCase('pt-BR').includes('suficiente'))
    assert.equal(await preview.getByText('Confirmar a conclusão deste tópico explicitamente.').count(), 1)
    assert.equal(await preview.getByLabel('Confirmar a conclusão deste tópico explicitamente.').isChecked(), false)
    await preview.getByLabel('Li a prévia e aprovo registrar o relatório e qualquer conclusão marcada acima.').check()
    await preview.getByRole('button', { name: 'Aprovar e registrar relatório' }).click()
    await page.waitForFunction(() => document.querySelector('#chat-session-text')?.value === '')
    const records = await getRecords()
    assert.equal(records.some(({ id }) => id.startsWith('topic-completion:web.fundamentos.http:')), false)
    assert.equal(records.find(({ id }) => id === 'roadmap-topic:web.fundamentos.http')?.data.status, 'Em andamento')
    return 'veredito suficiente, sem confirmação nem status Concluído automático'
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

} catch (error) {
  console.error(`E2E interrompido: ${error instanceof Error ? error.message : String(error)}`)
  process.exitCode = 1
} finally {
  await context.close()
  await browser.close()
  await new Promise((resolveClose, reject) => server.close((error) => error ? reject(error) : resolveClose()))
}
const failed = results.filter(({ passed }) => !passed)
console.log(`\nRelatórios E2E: ${results.length - failed.length} aprovados, ${failed.length} falhas.`)
