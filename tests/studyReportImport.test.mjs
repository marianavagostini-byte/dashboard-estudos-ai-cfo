import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'

// Etapa 3: gravação atômica dos relatórios v3 (IndexedDB fictício) e convivência com a
// sincronização (servidor em memória que reproduz push_study_records).

async function transpile(path, replacements = []) {
  let source = await readFile(new URL(path, import.meta.url), 'utf8')
  for (const [specifier, url] of replacements) source = source.replaceAll(`from '${specifier}'`, `from '${url}'`)
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } })
  return `data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`
}

const studyDataUrl = await transpile('../src/studyData.ts')
const studyCatalogUrl = await transpile('../src/studyCatalog.ts')
const learningRoadmapUrl = await transpile('../src/learningRoadmap.ts', [['./studyData', studyDataUrl]])
const studySessionUrl = await transpile('../src/studySession.ts', [['./studyData', studyDataUrl], ['./learningRoadmap', learningRoadmapUrl]])
const topicSessionUrl = await transpile('../src/studyTopicSession.ts', [['./studyCatalog', studyCatalogUrl]])
const catalogProgressUrl = await transpile('../src/catalogProgress.ts', [['./studyData', studyDataUrl], ['./studyCatalog', studyCatalogUrl]])
const databaseUrl = await transpile('../src/studyDatabase.ts', [
  ['./studyData', studyDataUrl], ['./catalogProgress', catalogProgressUrl], ['./learningRoadmap', learningRoadmapUrl],
  ['./studyCatalog', studyCatalogUrl], ['./studyTopicSession', topicSessionUrl], ['./studySession', studySessionUrl],
])
const profilesUrl = await transpile('../src/topicEvidenceProfiles.ts')
const evidenceUrl = await transpile('../src/learningEvidence.ts', [
  ['./studyData', studyDataUrl],
  ['./studyCatalog', studyCatalogUrl],
  ['./topicEvidenceProfiles', profilesUrl],
])
const reportUrl = await transpile('../src/studyReport.ts', [
  ['./studyData', studyDataUrl],
  ['./studyCatalog', studyCatalogUrl],
  ['./learningEvidence', evidenceUrl],
])
const syncUrl = await transpile('../src/syncEngine.ts', [['./studyData', studyDataUrl]])
const storeUrl = await transpile('../src/studyReportStore.ts', [
  ['./studyData', studyDataUrl], ['./catalogProgress', catalogProgressUrl], ['./studyCatalog', studyCatalogUrl],
  ['./learningEvidence', evidenceUrl], ['./studyReport', reportUrl], ['./syncEngine', syncUrl], ['./topicEvidenceProfiles', profilesUrl],
])
const reportDatabaseUrl = await transpile('../src/studyReportDatabase.ts', [
  ['./studyDatabase', databaseUrl], ['./studyData', studyDataUrl], ['./studyReport', reportUrl], ['./studyReportStore', storeUrl],
])

const { dbResetDatabase, importTopicStudySession, exportData } = await import(databaseUrl)
const { validateStudyRecords, validateBackup } = await import(studyDataUrl)
const { findStudyTopic } = await import(studyCatalogUrl)
const { validateStudyReport, computeReportFingerprint } = await import(reportUrl)
const { runSync, recordSignature, stableStringify, parseServerTimestamp } = await import(syncUrl)
const { planStudyReportOperation, findCompletionConflicts, loadStoredReports } = await import(storeUrl)
const { evaluateTopicEvidence } = await import(evidenceUrl)
const { getCatalogTopicStatus } = await import(catalogProgressUrl)
const {
  previewStudyReport, importStudyReport, previewTopicCompletion, confirmTopicCompletion, listCompletionConflicts,
} = await import(reportDatabaseUrl)

// ---------------------------------------------------------------- IndexedDB fictício

/** Mesmo modelo de tests/studyDatabase.test.mjs: abort desfaz tudo; falhas configuráveis. */
function createFakeIndexedDb(initialRecords = [], { failRead = false, failCommit = false, throwOnWrite = undefined } = {}) {
  const stores = {
    records: new Map(initialRecords.map((item) => [item.id, structuredClone(item)])),
    settings: new Map([['app', { key: 'app', value: { reviewIntervalDays: 3 } }]]),
  }
  const keyPaths = { records: 'id', settings: 'key' }
  const events = []
  const database = {
    objectStoreNames: { contains: (name) => name in stores },
    close() {},
    transaction(storeNames, mode = 'readonly') {
      const names = Array.isArray(storeNames) ? storeNames : [storeNames]
      const snapshot = Object.fromEntries(Object.entries(stores).map(([name, values]) => [name, new Map(values)]))
      let pending = 0
      let finished = false
      const rollback = () => {
        for (const [name, values] of Object.entries(snapshot)) {
          stores[name].clear()
          for (const [key, value] of values) stores[name].set(key, value)
        }
      }
      const transaction = {
        error: null, oncomplete: null, onabort: null, onerror: null,
        abort() {
          if (finished) throw new Error('InvalidStateError: a transação já terminou.')
          finished = true
          rollback()
          events.push('abort')
          queueMicrotask(() => transaction.onabort?.({ target: transaction }))
        },
        objectStore(name) {
          assert.ok(names.includes(name))
          const values = stores[name]
          const request = (run, { fail = false } = {}) => {
            if (finished) throw new Error('TransactionInactiveError: a transação não está ativa.')
            pending += 1
            const result = { result: undefined, error: null, onsuccess: null, onerror: null }
            queueMicrotask(() => {
              pending -= 1
              if (finished) return
              if (fail) {
                result.error = new Error('Falha fictícia ao ler os registros.')
                result.onerror?.({ target: result })
              } else {
                result.result = run()
                result.onsuccess?.({ target: result })
              }
              scheduleCompletion()
            })
            return result
          }
          const write = (item, { allowExisting }) => {
            if (mode !== 'readwrite') throw new Error('ReadOnlyError: transação somente leitura.')
            if (throwOnWrite && throwOnWrite(name, item)) throw new Error(`DataError fictício ao gravar ${item[keyPaths[name]]}.`)
            if (!allowExisting && values.has(item[keyPaths[name]])) throw new Error(`ConstraintError fictício: ${item[keyPaths[name]]} já existe.`)
            events.push(`${allowExisting ? 'put' : 'add'}:${item[keyPaths[name]]}`)
            return request(() => {
              values.set(item[keyPaths[name]], structuredClone(item))
              return item[keyPaths[name]]
            })
          }
          return {
            getAll: () => request(() => [...values.values()].map((item) => structuredClone(item)), { fail: failRead }),
            get: (key) => request(() => structuredClone(values.get(key))),
            add: (item) => write(item, { allowExisting: false }),
            put: (item) => write(item, { allowExisting: true }),
            clear: () => request(() => values.clear()),
            index: () => ({ getAll: (type) => request(() => [...values.values()].filter((item) => item.type === type).map((item) => structuredClone(item))) }),
          }
        },
      }
      const scheduleCompletion = () => {
        setTimeout(() => {
          if (finished || pending > 0) return
          finished = true
          if (failCommit && mode === 'readwrite') {
            rollback()
            transaction.error = new Error('Falha fictícia ao confirmar a transação.')
            events.push('abort')
            transaction.onabort?.({ target: transaction })
            return
          }
          events.push('complete')
          transaction.oncomplete?.({ target: transaction })
        }, 0)
      }
      queueMicrotask(scheduleCompletion)
      return transaction
    },
  }
  return {
    stores, events,
    indexedDB: { open() { const request = { result: database, error: null, onsuccess: null, onerror: null, onupgradeneeded: null }; queueMicrotask(() => request.onsuccess?.({ target: request })); return request } },
  }
}

async function withDb(fixture, run) {
  const original = globalThis.indexedDB
  globalThis.indexedDB = fixture.indexedDB
  dbResetDatabase()
  try { return await run() }
  finally {
    dbResetDatabase()
    if (original === undefined) delete globalThis.indexedDB
    else globalThis.indexedDB = original
  }
}

const recordsOf = (fixture) => [...fixture.stores.records.values()].sort((a, b) => a.id.localeCompare(b.id))
const snapshot = (fixture) => stableStringify(recordsOf(fixture))

// ---------------------------------------------------------------- relatórios fictícios

const HTTP = 'web.fundamentos.http'
const NOW = new Date()
const subs = (topicId) => findStudyTopic(topicId).topic.subtopics
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const daysAgo = (days) => new Date(NOW.getTime() - days * 86_400_000)

/** Relatório JSON (não validado) com exercícios [índice do subtópico, ajuda, resultado] e demonstrações. */
function reportJson(n, daysBack, exercises, demonstrations = [], suggested = 'Em andamento') {
  const start = daysAgo(daysBack)
  const used = new Set([...exercises.map(([index]) => index), ...demonstrations.map(([, index]) => index)])
  const all = subs(HTTP)
  return {
    schema_version: 3, report_id: uuid(n), source: 'teste',
    session: { started_at: start.toISOString(), ended_at: new Date(start.getTime() + 3_600_000).toISOString(), duration_minutes: 60 },
    studies: [{
      subject_id: 'web.fundamentos', topic_id: HTTP,
      subtopics: all.filter((_, index) => used.has(index)).map(({ id, title }) => ({ id, title, coverage: 'praticado' })),
      content_studied: ['HTTP'], consolidated: [], difficulties: [],
      exercises: exercises.map(([index, help, result = 'acertou'], position) => ({
        id: `r${n}e${position}`, description: 'Exercício', attempted: true, result, help_level: help, kind: 'exercicio',
        subtopics: [all[index].id], criteria: [], notes: null,
      })),
      demonstrations: demonstrations.map(([type, index]) => ({
        type, description: 'Explicou com as próprias palavras como o conceito funciona e quando usar.',
        subtopics: [all[index].id], criteria: [], integrated: false,
      })),
      suggested_status: suggested, justification: 'Justificativa.',
    }],
    next_step: null, notes: [],
  }
}

const R1 = reportJson(1, 6, [[0, 'Independente'], [1, 'Dica leve']], [['explicacao', 0]])
const R2 = reportJson(2, 3, [[2, 'Independente']], [['aplicacao', 2]])

async function previewAndImport(input, confirmCompletion = []) {
  const preview = await previewStudyReport(input, { confirmCompletion, allowFreeStudies: true })
  return importStudyReport(input, { approvedByUser: true, previewToken: preview.token, confirmCompletion, allowFreeStudies: true })
}

/** Banco com R1 e R2 importados (HTTP com evidência suficiente, em andamento). */
async function historyRecords() {
  const fixture = createFakeIndexedDb()
  await withDb(fixture, async () => {
    await previewAndImport(R1)
    await previewAndImport(R2)
  })
  return recordsOf(fixture)
}

// ---------------------------------------------------------------- gravação

test('prévia não grava; importação grava relatório e tópico numa transação; reimportação é idempotente', async () => {
  const fixture = createFakeIndexedDb()
  await withDb(fixture, async () => {
    const preview = await previewStudyReport(R1, { allowFreeStudies: true })
    assert.equal(fixture.stores.records.size, 0, 'a prévia é somente leitura')
    assert.equal(preview.outcome, 'aplicar')
    const result = await importStudyReport(R1, { approvedByUser: true, previewToken: preview.token, allowFreeStudies: true })
    assert.equal(result.outcome, 'aplicar')
    assert.deepEqual(result.statusChanges.map(({ to }) => to), ['Em andamento'])
    assert.deepEqual(recordsOf(fixture).map(({ id }) => id), [`gemini-report:${uuid(1)}`, `roadmap-topic:${HTTP}`])
    validateStudyRecords(recordsOf(fixture))

    const before = snapshot(fixture)
    const writesBefore = fixture.events.filter((event) => /^(add|put):/.test(event)).length
    const again = await previewAndImport(R1)
    assert.equal(again.outcome, 'ja_importado')
    assert.equal(snapshot(fixture), before)
    assert.equal(fixture.events.filter((event) => /^(add|put):/.test(event)).length, writesBefore, 'nenhuma gravação na reimportação')
    await assert.rejects(previewAndImport({ ...R1, notes: ['mudou'] }), /conteúdo diferente/)
    await assert.rejects(previewAndImport({ ...R1, report_id: uuid(50) }), /já foi importado como/)
    assert.equal(snapshot(fixture), before)
  })
})

test('aprovação explícita e token são obrigatórios', async () => {
  const fixture = createFakeIndexedDb()
  await withDb(fixture, async () => {
    const { token } = await previewStudyReport(R1, { allowFreeStudies: true })
    await assert.rejects(importStudyReport(R1, { approvedByUser: false, previewToken: token, allowFreeStudies: true }), /aprovação explícita/)
    await assert.rejects(importStudyReport(R1, { approvedByUser: true, previewToken: '', allowFreeStudies: true }), /Token da prévia/)
    await assert.rejects(importStudyReport({ ...R1, schema_version: 2 }, { approvedByUser: true, previewToken: token, allowFreeStudies: true }), /schema_version 3/)
    assert.equal(fixture.stores.records.size, 0)
  })
})

test('token de prévia desatualizado cancela a gravação sem alterar nada', async () => {
  const records = await historyRecords()
  const fixture = createFakeIndexedDb(records)
  await withDb(fixture, async () => {
    const R3 = reportJson(3, 1, [[0, 'Independente']])
    const preview = await previewStudyReport(R3, { allowFreeStudies: true })
    const topic = fixture.stores.records.get(`roadmap-topic:${HTTP}`)
    fixture.stores.records.set(topic.id, { ...topic, data: { ...topic.data, notes: 'editado em outra aba' }, updatedAt: new Date().toISOString() })
    const before = snapshot(fixture)
    await assert.rejects(importStudyReport(R3, { approvedByUser: true, previewToken: preview.token }), /mudaram desde a prévia/)
    assert.equal(snapshot(fixture), before)

    const confirmPreview = await previewTopicCompletion([HTTP])
    fixture.stores.records.set(`gemini-report:${uuid(77)}`, { id: `gemini-report:${uuid(77)}`, type: 'session', title: 'x', data: {}, createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' })
    await assert.rejects(confirmTopicCompletion([HTTP], { approvedByUser: true, previewToken: confirmPreview.token }), /mudaram desde a prévia/)
  })
})

test('atomicidade: falha em qualquer ponto não deixa gravação parcial', async () => {
  const records = await historyRecords()
  const R3 = reportJson(3, 1, [[1, 'Independente']])
  const clean = createFakeIndexedDb(records)
  const token = await withDb(clean, async () => (await previewStudyReport(R3, { confirmCompletion: [HTTP], allowFreeStudies: true })).token)
  const scenarios = {
    'falha na leitura': { failRead: true },
    'falha ao gravar o relatório': { throwOnWrite: (store, item) => item.id.startsWith('gemini-report:') },
    'falha ao gravar a confirmação': { throwOnWrite: (store, item) => item.id.startsWith('topic-completion:') },
    'falha ao gravar o tópico (última gravação)': { throwOnWrite: (store, item) => item.id.startsWith('roadmap-topic:') },
    'falha ao confirmar a transação': { failCommit: true },
  }
  for (const [name, options] of Object.entries(scenarios)) {
    const fixture = createFakeIndexedDb(records, options)
    const before = snapshot(fixture)
    await withDb(fixture, async () => {
      await assert.rejects(importStudyReport(R3, { approvedByUser: true, previewToken: token, confirmCompletion: [HTTP] }), undefined, name)
    })
    assert.equal(snapshot(fixture), before, name)
    assert.ok(fixture.events.includes('abort'), `${name}: transação abortada`)
    assert.ok(!fixture.events.includes('complete'), `${name}: nenhuma transação de escrita confirmada`)
  }
  await withDb(clean, async () => {
    const result = await importStudyReport(R3, { approvedByUser: true, previewToken: token, confirmCompletion: [HTTP] })
    assert.equal(result.confirmations.length, 1, 'sem falhas, a mesma operação é gravada')
  })
})

test('conclusão só com confirmação explícita; registro imutável; nunca rebaixa nem reconfirma', async () => {
  const fixture = createFakeIndexedDb(await historyRecords())
  await withDb(fixture, async () => {
    assert.equal(fixture.stores.records.get(`roadmap-topic:${HTTP}`).data.status, 'Em andamento', 'evidência suficiente não conclui sozinha')
    const preview = await previewTopicCompletion([HTTP])
    assert.equal(preview.evaluations[0].verdict, 'suficiente')
    const result = await confirmTopicCompletion([HTTP], { approvedByUser: true, previewToken: preview.token })
    const [{ recordId }] = result.confirmations
    assert.match(recordId, new RegExp(`^topic-completion:${HTTP.replaceAll('.', '\\.')}:[0-9a-f-]{36}$`))
    const confirmation = structuredClone(fixture.stores.records.get(recordId))
    const topic = fixture.stores.records.get(`roadmap-topic:${HTTP}`)
    assert.equal(topic.data.status, 'Concluído')
    assert.equal(topic.data.completionConfirmationId, recordId)
    assert.deepEqual(JSON.parse(topic.data.statusHistory).map(({ status }) => status), ['Em andamento', 'Concluído'])

    await assert.rejects(previewTopicCompletion([HTTP]), /já está concluído/)
    const failing = reportJson(4, 1, [[1, 'Independente', 'errou']])
    const later = await previewAndImport(failing)
    assert.deepEqual(later.statusChanges, [], 'relatório posterior com erro não rebaixa')
    assert.ok(later.warnings.some((warning) => warning.includes('revisão recomendada')))
    assert.equal(fixture.stores.records.get(`roadmap-topic:${HTTP}`).data.status, 'Concluído')
    assert.deepEqual(fixture.stores.records.get(recordId), confirmation, 'confirmação permanece idêntica')
    assert.deepEqual(await listCompletionConflicts(), [])
  })
})

test('compatibilidade: importadores v2 seguem funcionando e o backup inclui e valida os registros v3', async () => {
  const fixture = createFakeIndexedDb()
  await withDb(fixture, async () => {
    await previewAndImport(R1)
    const v2 = JSON.parse(await readFile(new URL('../integracao/entrada-chatgpt-v2.exemplo.json', import.meta.url), 'utf8'))
    const v2Result = await importTopicStudySession(v2, true)
    assert.equal(v2Result.sessionId, v2.session_id)
    const backup = await exportData()
    const validated = validateBackup(backup)
    assert.ok(validated.records.some(({ id }) => id === `gemini-report:${uuid(1)}`))
    assert.ok(validated.records.some(({ id }) => id === `chat-session:${v2.session_id}`))
    const historyList = validated.records.filter(({ type, id, data }) => type === 'session' && id === `chat-session:${data.sessionId}`)
    assert.deepEqual(historyList.map(({ id }) => id), [`chat-session:${v2.session_id}`], 'histórico v1/v2 não muda')
  })
})

// ---------------------------------------------------------------- sincronização

const md5 = (record) => createHash('md5').update(stableStringify(record)).digest('hex')
const validateRemote = (input) => validateStudyRecords([input])[0]

function createServer() {
  const rows = new Map()
  let clock = Date.parse('2026-11-18T12:00:00.000Z')
  const serverNow = () => new Date((clock += 1000)).toISOString().replace('Z', '123+00:00')
  return {
    rows,
    remote: {
      async pull(since) {
        return [...rows.values()]
          .filter((row) => !since || parseServerTimestamp(row.serverUpdatedAt) > Date.parse(since))
          .sort((a, b) => parseServerTimestamp(a.serverUpdatedAt) - parseServerTimestamp(b.serverUpdatedAt))
          .map(({ record, rev, serverUpdatedAt }) => ({ record: structuredClone(record), rev, serverUpdatedAt }))
      },
      async push(items) {
        return items.map(({ record, baseRev }) => {
          const current = rows.get(record.id)
          if (!current) {
            rows.set(record.id, { record: structuredClone(record), rev: 1, serverUpdatedAt: serverNow() })
            return { id: record.id, accepted: true, rev: 1, record: structuredClone(record) }
          }
          let wins
          if (stableStringify(current.record) === stableStringify(record)) wins = false
          else if (baseRev === current.rev) wins = true
          else {
            const incoming = Date.parse(record.updatedAt)
            const stored = Date.parse(current.record.updatedAt)
            wins = incoming !== stored ? incoming > stored : md5(record) > md5(current.record)
          }
          if (wins) {
            rows.set(record.id, { record: structuredClone(record), rev: current.rev + 1, serverUpdatedAt: serverNow() })
            return { id: record.id, accepted: true, rev: current.rev + 1, record: structuredClone(record) }
          }
          return { id: record.id, accepted: false, rev: current.rev, record: structuredClone(current.record) }
        })
      },
    },
  }
}

function createDevice(initial = []) {
  const records = new Map(initial.map((record) => [record.id, structuredClone(record)]))
  let state
  return {
    records,
    list: () => [...records.values()],
    store: {
      async listRecords() { return [...records.values()].map((record) => structuredClone(record)) },
      async applyIfUnchanged(items) {
        const outcomes = new Map()
        for (const { record, expected } of items) {
          const current = records.get(record.id)
          if ((current ? recordSignature(current) : null) === expected) {
            records.set(record.id, structuredClone(record))
            outcomes.set(record.id, 'applied')
          } else outcomes.set(record.id, 'changed')
        }
        return outcomes
      },
      async loadSyncState() { return state && structuredClone(state) },
      async saveSyncState(next) { state = structuredClone(next) },
    },
  }
}

const syncDevice = (device, server) => runSync(device.store, server.remote, 'u1', validateRemote)
async function settle(server, devices, rounds = 3) {
  for (let round = 0; round < rounds; round += 1) for (const device of devices) await syncDevice(device, server)
}
const deviceSnapshot = (device) => stableStringify([...device.records.values()].sort((a, b) => a.id.localeCompare(b.id)))
const serverSnapshot = (server) => stableStringify([...server.rows.values()].map(({ record }) => record).sort((a, b) => a.id.localeCompare(b.id)))

let confirmationCounter = 0
/** Aplica uma operação planejada diretamente num aparelho (mesmas funções da transação). */
async function operate(device, input, confirmCompletion = [], now = new Date().toISOString()) {
  const report = input ? validateStudyReport(input) : null
  const plan = planStudyReportOperation({
    records: device.list(), report, fingerprint: report ? await computeReportFingerprint(report) : null,
    confirmCompletion, now, today: now.slice(0, 10),
    newConfirmationId: (topicId) => `topic-completion:${topicId}:${uuid(500 + (confirmationCounter += 1))}`,
  })
  for (const record of plan.adds) {
    assert.ok(!device.records.has(record.id))
    device.records.set(record.id, structuredClone(record))
  }
  for (const record of plan.puts) device.records.set(record.id, structuredClone(record))
  return plan
}

const evaluationOn = (records) => evaluateTopicEvidence({
  topicId: HTTP, reports: loadStoredReports(records).reports,
  currentStatus: getCatalogTopicStatus(HTTP, records), statusOf: (id) => getCatalogTopicStatus(id, records),
})

test('mesmo relatório importado em dois aparelhos gera um único registro no servidor, sem conflito', async () => {
  const server = createServer()
  const computer = createDevice()
  const phone = createDevice()
  await operate(computer, R1)
  await operate(phone, R1)
  await settle(server, [computer, phone])
  const row = server.rows.get(`gemini-report:${uuid(1)}`)
  assert.equal(row.rev, 1, 'conteúdo idêntico: o servidor não cria nova revisão')
  assert.equal(deviceSnapshot(computer), serverSnapshot(server))
  assert.equal(deviceSnapshot(phone), serverSnapshot(server))
})

test('mesmo conteúdo com IDs diferentes em dois aparelhos: os dois registros chegam a todos, evidência contada uma vez', async () => {
  const server = createServer()
  const computer = createDevice()
  const phone = createDevice()
  await operate(computer, R1)
  await operate(phone, { ...R1, report_id: uuid(30) })
  await settle(server, [computer, phone])
  for (const device of [computer, phone]) {
    assert.ok(device.records.has(`gemini-report:${uuid(1)}`))
    assert.ok(device.records.has(`gemini-report:${uuid(30)}`))
  }
  const evaluation = evaluationOn(computer.list())
  assert.equal(evaluation.counts.successes, 2, 'dois acertos, não quatro')
  assert.deepEqual(evaluationOn(phone.list()), evaluation)
  await assert.rejects(operate(computer, { ...R1, report_id: uuid(31) }), /já foi importado como/)
})

test('ordem de chegada variável: avaliação determinística e divergências detectadas em cada estado intermediário', async () => {
  const source = createDevice()
  await operate(source, R1)
  await operate(source, R2)
  const base = source.list().map((record) => structuredClone(record))
  await operate(source, null, [HTTP])
  const all = source.list()
  const late = all.filter((record) => !base.some(({ id, updatedAt }) => id === record.id && updatedAt === record.updatedAt))
  const ids = late.map(({ id }) => id).sort()
  assert.equal(ids.length, 2, 'confirmação e tópico chegam depois')
  const report2 = base.find(({ id }) => id === `gemini-report:${uuid(2)}`)
  const baseWithoutR2 = base.filter(({ id }) => id !== report2.id)
  const finalEvaluation = evaluationOn(all)
  const pieces = [report2, ...late]
  const permutations = (list) => list.length <= 1 ? [list] : list.flatMap((item, index) => permutations([...list.slice(0, index), ...list.slice(index + 1)]).map((rest) => [item, ...rest]))
  for (const order of permutations(pieces)) {
    const received = new Map(baseWithoutR2.map((record) => [record.id, record]))
    for (const record of order) {
      received.set(record.id, record)
      const records = [...received.values()]
      const conflicts = findCompletionConflicts(records)
      const hasConfirmation = records.some(({ id }) => id.startsWith('topic-completion:'))
      const topicConcluded = received.get(`roadmap-topic:${HTTP}`).data.status === 'Concluído'
      if (hasConfirmation && !topicConcluded) assert.deepEqual(conflicts.map(({ kind }) => kind), ['confirmado_sem_conclusao'])
      else if (!hasConfirmation && topicConcluded) assert.deepEqual(conflicts.map(({ kind }) => kind), ['confirmacao_nao_recebida'])
      else assert.deepEqual(conflicts, [])
    }
    const records = [...received.values()]
    assert.deepEqual(evaluationOn(records).evidenceIds, finalEvaluation.evidenceIds)
    assert.deepEqual(findCompletionConflicts(records), [])
  }
})

test('edição concorrente do tópico: confirmação imutável preservada, divergência detectada e não reparada', async () => {
  const server = createServer()
  const computer = createDevice()
  const phone = createDevice()
  await operate(computer, R1)
  await operate(computer, R2)
  await settle(server, [computer, phone])

  const confirmation = await operate(computer, null, [HTTP])
  const confirmationId = confirmation.confirmations[0].recordId
  const confirmationRecord = structuredClone(computer.records.get(confirmationId))
  const reportRecords = [...computer.records.values()].filter(({ id }) => id.startsWith('gemini-report:')).map((record) => structuredClone(record))

  const topicId = `roadmap-topic:${HTTP}`
  const offlineEdit = structuredClone(phone.records.get(topicId))
  offlineEdit.data.notes = 'anotação feita no celular sem internet'
  offlineEdit.updatedAt = new Date(Date.now() + 60_000).toISOString()
  phone.records.set(topicId, offlineEdit)

  await syncDevice(computer, server)
  await settle(server, [phone, computer])
  for (const device of [computer, phone]) {
    assert.equal(device.records.get(topicId).data.status, 'Em andamento', 'a edição mais recente venceu no registro do tópico')
    assert.deepEqual(device.records.get(confirmationId), confirmationRecord, 'confirmação imutável chegou intacta')
    for (const record of reportRecords) assert.deepEqual(device.records.get(record.id), record)
    assert.deepEqual(findCompletionConflicts(device.list()).map(({ kind, topicId: id, confirmationIds }) => [kind, id, confirmationIds]),
      [['confirmado_sem_conclusao', HTTP, [confirmationId]]])
  }
  for (const id of [confirmationId, ...reportRecords.map(({ id: recordId }) => recordId)]) assert.equal(server.rows.get(id).rev, 1, `${id} nunca foi sobrescrito`)
  assert.equal(server.rows.get(topicId).rev, 3, 'versões substituídas do tópico ficam no histórico do servidor')

  await settle(server, [computer, phone])
  assert.equal(computer.records.get(topicId).data.status, 'Em andamento', 'nenhum reparo automático')
})

test('sincronização recusa conteúdo de relatório v3 divergente e a versão adulterada não gera evidências', async () => {
  const server = createServer()
  const originalDevice = createDevice()
  await operate(originalDevice, R1)
  await syncDevice(originalDevice, server)
  const originalReport = originalDevice.records.get(`gemini-report:${uuid(1)}`)
  const serverSnapshotBefore = serverSnapshot(server)
  const alteredBody = JSON.parse(originalReport.data.report)
  alteredBody.notes = [...alteredBody.notes, 'alteração com fingerprint antigo']
  const alteredReport = {
    ...originalReport,
    data: { ...originalReport.data, report: JSON.stringify(alteredBody) },
  }
  const divergentDevice = createDevice(originalDevice.list().map((record) =>
    record.id === originalReport.id ? alteredReport : record))

  await assert.rejects(syncDevice(divergentDevice, server), /registro v3 imutável.*nenhuma alteração foi enviada/)
  assert.equal(serverSnapshot(server), serverSnapshotBefore)
  const stored = loadStoredReports([alteredReport])
  assert.deepEqual(stored.reports, [])
  assert.equal(stored.invalid[0].recordId, alteredReport.id)
  assert.match(stored.invalid[0].reason, /impressão digital não corresponde/)
  const evaluation = evaluationOn([alteredReport])
  assert.deepEqual(evaluation.evidenceIds, [])
})
