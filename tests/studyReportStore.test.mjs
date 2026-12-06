import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import ts from 'typescript'

async function load(path, replacements = []) {
  let source = await readFile(new URL(path, import.meta.url), 'utf8')
  for (const [specifier, url] of replacements) source = source.replaceAll(`from '${specifier}'`, `from '${url}'`)
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } })
  const url = `data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`
  return { url, module: await import(url) }
}

const data = await load('../src/studyData.ts')
const catalog = await load('../src/studyCatalog.ts')
const progress = await load('../src/catalogProgress.ts', [['./studyData', data.url], ['./studyCatalog', catalog.url]])
const profiles = await load('../src/topicEvidenceProfiles.ts')
const evidence = await load('../src/learningEvidence.ts', [
  ['./studyData', data.url],
  ['./studyCatalog', catalog.url],
  ['./topicEvidenceProfiles', profiles.url],
])
const reportModule = await load('../src/studyReport.ts', [
  ['./studyData', data.url],
  ['./studyCatalog', catalog.url],
  ['./learningEvidence', evidence.url],
])
const sync = await load('../src/syncEngine.ts', [['./studyData', data.url]])
const store = await load('../src/studyReportStore.ts', [
  ['./studyData', data.url], ['./catalogProgress', progress.url], ['./studyCatalog', catalog.url],
  ['./learningEvidence', evidence.url], ['./studyReport', reportModule.url], ['./syncEngine', sync.url],
  ['./topicEvidenceProfiles', profiles.url],
])
const repair = await load('../src/completionRepair.ts', [
  ['./studyCatalog', catalog.url], ['./studyData', data.url], ['./catalogProgress', progress.url],
  ['./studyReportStore', store.url], ['./syncEngine', sync.url],
])

const { validateStudyRecords, setCatalogTopicStatus } = data.module
const { findStudyTopic, studyTopics } = catalog.module
const { validateStudyReport, computeReportFingerprint } = reportModule.module
const {
  buildReportRecord, loadStoredReports, planStudyReportOperation, findCompletionConflicts,
  orderTopicsForCompletion, computeOperationToken, reportContentKey, isReportRecord,
} = store.module
const {
  planCompletionRepair, unresolvedCompletionConflicts, completionRepairRecordKind,
  completionRepairRecordPrefix,
} = repair.module

const NOW = '2026-11-18T20:00:00.000Z'
const TODAY = '2026-11-18'
const HTTP = 'web.fundamentos.http'
const BASICO = 'web.javascript.basico'
const ESTRUTURAS = 'web.javascript.estruturas'
const explanation = 'Explicou com as próprias palavras como o conceito funciona e quando usar.'

let counter = 0
const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const subs = (topicId) => findStudyTopic(topicId).topic.subtopics.map(({ id }) => id)

/** Estudo de um tópico: exercícios [subtópico, ajuda, resultado] e demonstrações [tipo, subtópico]. */
function study(topicId, exercises, demonstrations = [], suggested = 'Em andamento') {
  const resolved = findStudyTopic(topicId)
  const used = new Set([...exercises.map(([sub]) => sub), ...demonstrations.map(([, sub]) => sub)])
  return {
    subject_id: resolved.subject.id, topic_id: topicId,
    subtopics: resolved.topic.subtopics.filter(({ id }) => used.has(id)).map(({ id, title }) => ({ id, title, coverage: 'praticado' })),
    content_studied: ['conteúdo'], consolidated: [], difficulties: [],
    exercises: exercises.map(([sub, help, result = 'acertou']) => ({
      id: `e${(counter += 1)}`, description: 'Exercício', attempted: true, result, help_level: help,
      kind: 'exercicio', subtopics: [sub], criteria: [], notes: null,
    })),
    demonstrations: demonstrations.map(([type, sub]) => ({ type, description: explanation, subtopics: [sub], criteria: [], integrated: false })),
    suggested_status: suggested, justification: 'Justificativa.',
  }
}

function report(n, day, studies) {
  return validateStudyReport({
    schema_version: 3, report_id: uuid(n), source: 'teste',
    session: { started_at: `2026-11-${day}T19:00:00-03:00`, ended_at: `2026-11-${day}T20:00:00-03:00`, duration_minutes: 60 },
    studies, next_step: null, notes: [],
  }, { now: new Date(NOW) })
}

async function reportRecord(value) {
  return buildReportRecord(value, await computeReportFingerprint(value))
}

/** Dois dias de evidência suficiente (nível 2) para um tópico de 3 subtópicos. */
function sufficientPair(topicId, first, second, suggested = 'Em andamento') {
  const [a, b, c] = subs(topicId)
  return [
    study(topicId, [[a, 'Independente'], [b, 'Dica leve']], [['explicacao', a]], suggested),
    study(topicId, [[c, 'Independente']], [['aplicacao', c]], suggested),
  ].map((value, index) => ({ value, day: index === 0 ? first : second }))
}

function topicRecord(topicId, status, extra = {}) {
  const resolved = findStudyTopic(topicId)
  const record = setCatalogTopicStatus({ id: topicId, title: resolved.topic.title, phaseId: resolved.phase.id, subjectId: resolved.subject.id }, undefined, status, '2026-11-01', '2026-11-01T10:00:00.000Z')
  Object.assign(record.data, extra)
  return record
}

function completionConfirmation(topicId, suffix = 'x', dataOverrides = {}) {
  return {
    id: `topic-completion:${topicId}:${suffix}`,
    type: 'session',
    title: 'Confirmação sintética',
    data: {
      kind: 'topicCompletionConfirmation',
      schemaVersion: '1',
      topicId,
      confirmedAt: NOW,
      confirmedByUser: 'true',
      evaluatorVersion: '1',
      criteriaSetId: 'aaaaaaaaaaaaaa',
      ...dataOverrides,
    },
    createdAt: NOW,
    updatedAt: NOW,
  }
}

async function plan(records, value, confirmCompletion = [], extra = {}) {
  const fingerprint = value ? await computeReportFingerprint(value) : null
  let n = 0
  return planStudyReportOperation({
    records, report: value, fingerprint, confirmCompletion, now: NOW, today: TODAY,
    newConfirmationId: (topicId) => `topic-completion:${topicId}:${uuid(900 + (n += 1))}`, ...extra,
  })
}

/** Aplica um plano a uma lista de registros (simula a gravação). */
function apply(records, result) {
  const map = new Map(records.map((record) => [record.id, record]))
  for (const record of result.adds) {
    assert.ok(!map.has(record.id), `add não pode sobrescrever ${record.id}`)
    map.set(record.id, record)
  }
  for (const record of result.puts) map.set(record.id, record)
  return [...map.values()]
}

/** Estado com o primeiro relatório de evidência suficiente já importado para HTTP. */
async function httpHistory() {
  const [first, second] = sufficientPair(HTTP, 10, 12)
  const r1 = report(1, first.day, [first.value])
  const r2 = report(2, second.day, [second.value])
  let records = apply([], await plan([], r1))
  return { r1, r2, records }
}

test('registro do relatório é determinístico, compatível com versões antigas e fica fora do histórico v1/v2', async () => {
  const value = report(1, 10, [study(HTTP, [[subs(HTTP)[0], 'Independente']])])
  const record = await reportRecord(value)
  assert.deepEqual(await reportRecord(structuredClone(value)), record)
  assert.equal(record.id, `gemini-report:${uuid(1)}`)
  assert.equal(record.type, 'session')
  assert.equal(record.updatedAt, value.session.ended_at)
  validateStudyRecords([record])
  assert.ok(Object.values(record.data).every((field) => typeof field === 'string'))
  assert.equal(record.id === `chat-session:${record.data.sessionId}`, false, 'não aparece no histórico de sessões v1/v2')
  assert.deepEqual(JSON.parse(record.data.report), value)
  assert.equal(isReportRecord({ ...record, id: 'chat-session:x' }), false)
})

test('importar grava o relatório, inicia o tópico e preserva o histórico de status', async () => {
  const existing = topicRecord(HTTP, 'Em andamento', { notes: 'anotação da usuária' })
  const value = report(1, 10, [study(HTTP, [[subs(HTTP)[0], 'Independente']])])
  let result = await plan([], value)
  assert.equal(result.outcome, 'aplicar')
  assert.deepEqual(result.adds.map(({ id }) => id), [`gemini-report:${uuid(1)}`])
  assert.deepEqual(result.statusChanges.map(({ topicId, from, to }) => [topicId, from, to]), [[HTTP, 'Disponível', 'Em andamento']])
  validateStudyRecords([...result.adds, ...result.puts])

  result = await plan([existing], value)
  assert.deepEqual(result.puts, [], 'tópico já em andamento não é regravado')
  assert.equal(result.statusChanges.length, 0)
})

test('nenhuma conclusão automática: evidência suficiente e sugestão do Gemini não concluem sem confirmação', async () => {
  const [first, second] = sufficientPair(HTTP, 10, 12, 'Concluído')
  let records = apply([], await plan([], report(1, first.day, [first.value])))
  const result = await plan(records, report(2, second.day, [second.value]))
  const evaluation = result.evaluations.find(({ topicId }) => topicId === HTTP)
  assert.equal(evaluation.verdict, 'suficiente', 'a avaliação considera o histórico dos dois relatórios')
  assert.equal(result.confirmations.length, 0)
  records = apply(records, result)
  assert.equal(records.find(({ id }) => id === `roadmap-topic:${HTTP}`).data.status, 'Em andamento')
  assert.equal(records.filter(({ id }) => id.startsWith('topic-completion:')).length, 0)
})

test('confirmação explícita grava registro imutável completo e conclui o tópico', async () => {
  const { r2, records } = await httpHistory()
  const result = await plan(records, r2, [HTTP])
  assert.equal(result.confirmations.length, 1)
  const confirmation = result.adds.find(({ id }) => id.startsWith('topic-completion:'))
  assert.equal(confirmation.data.kind, 'topicCompletionConfirmation')
  assert.equal(confirmation.data.confirmedByUser, 'true')
  assert.equal(confirmation.data.verdict, 'suficiente')
  assert.equal(confirmation.data.evaluatorVersion, evidence.module.evaluatorVersion)
  assert.match(confirmation.data.criteriaSetId, /^[0-9a-f]{14}$/)
  assert.equal(confirmation.data.statusBefore, 'Em andamento')
  assert.equal(confirmation.data.provisionalLevel, 'true')
  assert.deepEqual(JSON.parse(confirmation.data.reportIds), [uuid(1), uuid(2)])
  assert.ok(JSON.parse(confirmation.data.evidenceIds).length >= 5)
  assert.ok(JSON.parse(confirmation.data.checklist).every(({ met }) => met))
  const topic = result.puts.find(({ data }) => data.topicId === HTTP)
  assert.equal(topic.data.status, 'Concluído')
  assert.equal(topic.data.completedAt, TODAY)
  assert.equal(topic.data.completionConfirmationId, confirmation.id)
  assert.deepEqual(JSON.parse(topic.data.statusHistory).map(({ status }) => status), ['Em andamento', 'Concluído'])
  validateStudyRecords(apply(records, result))
})

test('conclusão recusada sem veredito suficiente, sem relatório nem tópicos, e com ID de confirmação existente', async () => {
  const { r1, r2, records } = await httpHistory()
  await assert.rejects(plan([], r1, [HTTP]), /não pode ser concluído/)
  await assert.rejects(plan(records, null, []), /Nada a fazer/)
  await assert.rejects(plan(records, r2, [HTTP], { newConfirmationId: () => `gemini-report:${uuid(1)}` }), /ID de confirmação inválido/)
  const clash = `topic-completion:${HTTP}:${uuid(1)}`
  const occupied = [...records, { id: clash, type: 'session', title: 'x', data: {}, createdAt: NOW, updatedAt: NOW }]
  await assert.rejects(plan(occupied, r2, [HTTP], { newConfirmationId: () => clash }), /não pode ser sobrescrito/)
})

test('reconclusão preserva o histórico de conclusões anterior', async () => {
  const { r2, records } = await httpHistory()
  const reopened = records.map((record) => record.id === `roadmap-topic:${HTTP}` ? { ...record, data: { ...record.data, completedAt: '2026-10-01' } } : record)
  const topic = (await plan(reopened, r2, [HTTP])).puts.find(({ data }) => data.topicId === HTTP)
  assert.deepEqual(JSON.parse(topic.data.completionHistory), ['2026-10-01'])
  assert.equal(topic.data.completedAt, TODAY)
})

test('tópico concluído nunca é rebaixado por relatório posterior, nem com falha nova', async () => {
  const concluded = topicRecord(HTTP, 'Concluído')
  const failure = report(5, 15, [study(HTTP, [[subs(HTTP)[1], 'Independente', 'errou']], [], 'Em andamento')])
  const result = await plan([concluded], failure)
  assert.deepEqual(result.puts, [])
  assert.deepEqual(result.statusChanges, [])
  const evaluation = result.evaluations.find(({ topicId }) => topicId === HTTP)
  assert.equal(evaluation.verdict, 'ja_concluido')
  assert.ok(result.warnings.some((warning) => warning.includes('revisão recomendada')))
  await assert.rejects(plan([concluded], null, [HTTP]), /já está concluído/)
})

test('idempotência e duplicidade: mesmo ID e conteúdo, mesmo ID com outro conteúdo, mesmo conteúdo com outro ID', async () => {
  const value = report(1, 10, [study(HTTP, [[subs(HTTP)[0], 'Independente']])])
  const records = apply([], await plan([], value))
  const again = await plan(records, value)
  assert.equal(again.outcome, 'ja_importado')
  assert.deepEqual([again.adds, again.puts], [[], []])
  await assert.rejects(plan(records, value, [HTTP]), /já foi importado/)

  const changed = validateStudyReport({ ...structuredClone(value), notes: ['outro conteúdo'] }, { now: new Date(NOW) })
  await assert.rejects(plan(records, changed), /já existe com conteúdo diferente/)

  const tampered = records.map((record) => isReportRecord(record) ? { ...record, data: { ...record.data, fingerprint: 'f'.repeat(64) } } : record)
  await assert.rejects(plan(tampered, value), /conteúdo diferente/)

  const regenerated = validateStudyReport({ ...structuredClone(value), report_id: uuid(7) }, { now: new Date(NOW) })
  await assert.rejects(plan(records, regenerated), new RegExp(`já foi importado como ${uuid(1)}`))
})

test('mesmo conteúdo com IDs diferentes vindo de aparelhos: ambos preservados, evidência contada uma vez, em qualquer ordem', async () => {
  const value = report(3, 10, [study(HTTP, [[subs(HTTP)[0], 'Independente'], [subs(HTTP)[1], 'Independente']])])
  const twin = validateStudyReport({ ...structuredClone(value), report_id: uuid(2) }, { now: new Date(NOW) })
  const records = [await reportRecord(value), await reportRecord(twin)]
  for (const order of [records, [...records].reverse()]) {
    const stored = loadStoredReports(order)
    assert.equal(stored.entries.size, 2)
    assert.deepEqual(stored.reports.map(({ report_id: id }) => id), [uuid(2)], 'o menor report_id é o canônico')
    assert.equal(stored.entries.get(`gemini-report:${uuid(3)}`).duplicateOf, uuid(2))
  }
  const forward = await plan(records, null, [], { confirmCompletion: [] }).catch((error) => error)
  assert.match(forward.message, /Nada a fazer/)
  const next = report(9, 12, [study(HTTP, [[subs(HTTP)[2], 'Independente']])])
  const evaluationFor = async (order) => (await plan(order, next)).evaluations[0]
  const a = await evaluationFor(records)
  const b = await evaluationFor([...records].reverse())
  assert.deepEqual(a, b)
  assert.equal(a.counts.successes, 3, 'os dois acertos do relatório duplicado contam uma vez só')
})

test('relatórios armazenados inválidos são preservados e ignorados com aviso', async () => {
  const good = await reportRecord(report(1, 10, [study(HTTP, [[subs(HTTP)[0], 'Independente']])]))
  const broken = { ...good, id: `gemini-report:${uuid(4)}`, data: { ...good.data, reportId: uuid(4), report: '{quebrado' } }
  const mismatched = { ...good, id: `gemini-report:${uuid(5)}`, data: { ...good.data, reportId: uuid(5) } }
  const alteredReport = JSON.parse(good.data.report)
  alteredReport.notes = [...alteredReport.notes, 'conteúdo adulterado']
  const staleFingerprint = { ...good, data: { ...good.data, report: JSON.stringify(alteredReport) } }
  const invalidFingerprint = {
    ...good,
    id: `gemini-report:${uuid(6)}`,
    data: { ...good.data, reportId: uuid(6), fingerprint: 'not-a-sha256', report: JSON.stringify({ ...JSON.parse(good.data.report), report_id: uuid(6) }) },
  }
  const stored = loadStoredReports([good, broken, mismatched, staleFingerprint, invalidFingerprint])
  assert.deepEqual(stored.invalid.map(({ recordId }) => recordId).sort(), [broken.id, mismatched.id, staleFingerprint.id, invalidFingerprint.id].sort())
  assert.match(stored.invalid.find(({ recordId }) => recordId === staleFingerprint.id).reason, /impressão digital não corresponde/)
  assert.match(stored.invalid.find(({ recordId }) => recordId === invalidFingerprint.id).reason, /impressão digital ausente ou inválida/)
  assert.equal(stored.reports.length, 1)
  const result = await plan([good, broken, mismatched, staleFingerprint, invalidFingerprint], null, [], { confirmCompletion: [] }).catch(() => null)
  assert.equal(result, null)
  const withReport = await plan([good, broken, mismatched, staleFingerprint, invalidFingerprint], report(7, 12, [study(HTTP, [[subs(HTTP)[1], 'Independente']])]))
  assert.equal(withReport.warnings.filter((warning) => warning.includes('preservado e ignorado')).length, 4)
  assert.ok(withReport.adds.every(({ id }) => ![broken.id, mismatched.id, staleFingerprint.id, invalidFingerprint.id].includes(id)))
  const sameIdAsBroken = report(4, 12, [study(HTTP, [[subs(HTTP)[1], 'Independente']])])
  await assert.rejects(plan([broken], sameIdAsBroken), /já existe com conteúdo diferente/)

  const tamperedEvaluation = evidence.module.evaluateTopicEvidence({
    topicId: HTTP,
    reports: loadStoredReports([staleFingerprint]).reports,
    currentStatus: 'Em andamento',
    statusOf: () => 'Concluído',
  })
  assert.deepEqual(tamperedEvaluation.evidenceIds, [])
  assert.equal(tamperedEvaluation.counts.successes, 0)
})

test('pré-requisitos: pendente, concluído na mesma operação em ordem válida, e dependente recusado se o pré-requisito falhar', async () => {
  const pairs = [...sufficientPair(BASICO, 10, 12), ...sufficientPair(ESTRUTURAS, 10, 12)]
  const r1 = report(1, 10, pairs.filter(({ day }) => day === 10).map(({ value }) => value))
  const r2 = report(2, 12, pairs.filter(({ day }) => day === 12).map(({ value }) => value))
  const records = apply([], await plan([], r1))

  await assert.rejects(plan(records, r2, [ESTRUTURAS]), /Pré-requisitos concluídos.*web\.javascript\.basico/)
  const both = await plan(records, r2, [ESTRUTURAS, BASICO])
  assert.deepEqual(both.confirmations.map(({ topicId }) => topicId), [BASICO, ESTRUTURAS], 'pré-requisito concluído primeiro')
  assert.ok(both.puts.every(({ data }) => data.status === 'Concluído'))

  const onlyEstruturas = report(3, 12, [pairs.find(({ day, value }) => day === 12 && value.topic_id === ESTRUTURAS).value])
  await assert.rejects(plan(records, onlyEstruturas, [BASICO, ESTRUTURAS]), new RegExp(`${BASICO} não pode ser concluído`))
})

test('dependências ausentes e ciclos são detectados antes de qualquer gravação', async () => {
  const graph = { a: ['b'], b: ['c'], c: ['a'], d: ['nao.existe'], e: [] }
  const prerequisitesOf = (id) => graph[id]
  assert.throws(() => orderTopicsForCompletion(['a'], prerequisitesOf), /Ciclo de pré-requisitos detectado: a → b → c → a/)
  assert.throws(() => orderTopicsForCompletion(['d'], prerequisitesOf), /nao\.existe \(de d\) não existe/)
  assert.throws(() => orderTopicsForCompletion(['x'], prerequisitesOf), /x não existe no catálogo/)
  assert.throws(() => orderTopicsForCompletion(['e', 'e'], prerequisitesOf), /repetidos/)
  assert.deepEqual(orderTopicsForCompletion(['b2', 'a2'], (id) => ({ a2: [], b2: ['m'], m: ['a2'] })[id]), ['a2', 'b2'], 'ordem respeita dependência indireta')

  const { r2, records } = await httpHistory()
  const cyclic = (id) => (id === HTTP ? [BASICO] : id === BASICO ? [HTTP] : [])
  await assert.rejects(plan(records, r2, [HTTP], { prerequisitesOf: cyclic }), /Ciclo/)
  await assert.rejects(plan(records, r2, [HTTP], { prerequisitesOf: (id) => (id === HTTP ? ['sumiu'] : id === 'sumiu' ? undefined : []) }), /sumiu/)
  await assert.rejects(plan(records, r2, ['nao.existe']), /não existe no catálogo/)
})

test('o catálogo real não tem ciclos nem pré-requisitos inexistentes', () => {
  const ordered = orderTopicsForCompletion(studyTopics.map(({ id }) => id))
  assert.equal(ordered.length, studyTopics.length)
  const position = new Map(ordered.map((id, index) => [id, index]))
  for (const topic of studyTopics) for (const prerequisite of topic.prerequisites ?? []) assert.ok(position.get(prerequisite) < position.get(topic.id))
})

test('planejamento e token são determinísticos e independem da ordem dos registros', async () => {
  const { r2, records } = await httpHistory()
  const extra = [topicRecord(BASICO, 'Em andamento'), topicRecord('web.vite.dev-server', 'Concluído')]
  const all = [...records, ...extra]
  const forward = await plan(all, r2, [HTTP])
  const backward = await plan([...all].reverse(), r2, [HTTP])
  assert.deepEqual(backward, forward)
  assert.equal(computeOperationToken(all, null), computeOperationToken([...all].reverse(), null))
})

test('token muda quando relatórios, confirmações ou tópicos mudam', async () => {
  const { records } = await httpHistory()
  const base = computeOperationToken(records, null)
  assert.notEqual(computeOperationToken([...records, topicRecord(BASICO, 'Em andamento')], null), base)
  assert.notEqual(computeOperationToken(records, 'a'.repeat(64)), base)
  const changed = records.map((record) => record.type === 'roadmapStage' ? { ...record, updatedAt: '2026-11-18T21:00:00.000Z' } : record)
  assert.notEqual(computeOperationToken(changed, null), base)
  assert.equal(computeOperationToken([...records, { id: 'outro', type: 'topic', title: 'x', data: {}, createdAt: NOW, updatedAt: NOW }], null), base, 'registros não relacionados não invalidam a prévia')
})

test('divergências entre confirmação e status são detectadas sem reparo', async () => {
  const { r2, records } = await httpHistory()
  const result = await plan(records, r2, [HTTP])
  const complete = apply(records, result)
  assert.deepEqual(findCompletionConflicts(complete), [])
  const confirmation = result.adds.find(({ id }) => id.startsWith('topic-completion:'))
  const topic = result.puts[0]

  const withoutTopicUpdate = complete.map((record) => record.id === topic.id ? records.find(({ id }) => id === topic.id) : record)
  assert.deepEqual(findCompletionConflicts(withoutTopicUpdate).map(({ kind, topicId, currentStatus }) => [kind, topicId, currentStatus]),
    [['confirmado_sem_conclusao', HTTP, 'Em andamento']])

  const withoutConfirmation = complete.filter(({ id }) => id !== confirmation.id)
  assert.deepEqual(findCompletionConflicts(withoutConfirmation).map(({ kind, confirmationIds }) => [kind, confirmationIds]),
    [['confirmacao_nao_recebida', [confirmation.id]]])

  const nextReport = report(8, 16, [study(HTTP, [[subs(HTTP)[0], 'Independente']])])
  const later = await plan(withoutTopicUpdate, nextReport)
  assert.equal(later.conflicts.length, 1)
  assert.ok(later.warnings.some((warning) => warning.includes('nenhuma foi reparada')))
  assert.deepEqual(later.puts, [], 'tópico em andamento continua em andamento; nada é reparado')
})

test('conteúdo do relatório usado na impressão digital ignora o report_id', async () => {
  const value = report(1, 10, [study(HTTP, [[subs(HTTP)[0], 'Independente']])])
  const twin = { ...value, report_id: uuid(2) }
  assert.equal(reportContentKey(value), reportContentKey(twin))
  assert.equal(await computeReportFingerprint(value), await computeReportFingerprint(twin))
})

test('reparo de conclusão restaura somente com pré-requisitos atuais e manutenção registra decisão imutável', () => {
  const conflict = { kind: 'confirmado_sem_conclusao', topicId: 'dados.fundamentos.transacoes', currentStatus: 'Em andamento', topicUpdatedAt: NOW, confirmationIds: ['topic-completion:dados.fundamentos.transacoes:x'] }
  const noPrerequisiteRecords = [
    { id: 'topic-completion:dados.fundamentos.transacoes:x', type: 'session', title: 'confirmação', data: { kind: 'topicCompletionConfirmation', topicId: conflict.topicId, confirmedByUser: 'true', confirmedAt: NOW, evaluatorVersion: '1', criteriaSetId: 'aaaaaaaaaaaaaa' }, createdAt: NOW, updatedAt: NOW },
  ]
  assert.throws(() => planCompletionRepair({
    records: noPrerequisiteRecords, conflict, decision: 'restaurar_conclusao', now: NOW, today: TODAY,
    newDecisionId: () => `${completionRepairRecordPrefix}aaaaaaaaaa`,
  }), /pré-requisitos atuais/)

  const modelagem = topicRecord('dados.fundamentos.modelagem', 'Concluído')
  const records = [
    ...noPrerequisiteRecords,
    modelagem,
  ]
  const preview = planCompletionRepair({
    records, conflict, decision: 'restaurar_conclusao', now: NOW, today: TODAY,
    newDecisionId: () => `${completionRepairRecordPrefix}bbbbbbbbbb`,
  })
  assert.equal(preview.put?.data.status, 'Concluído')
  assert.equal(preview.add?.data.kind, completionRepairRecordKind)
  assert.equal(preview.add?.data.confirmedByUser, 'true')

  const maintain = planCompletionRepair({
    records: noPrerequisiteRecords, conflict, decision: 'manter_status_atual', now: NOW, today: TODAY,
    newDecisionId: () => `${completionRepairRecordPrefix}cccccccccc`,
  })
  assert.equal(maintain.put, null)
  assert.equal(maintain.add?.data.statusAfter, 'Bloqueado')
})

test('reparo aceita pré-requisitos compartilhados concluídos no grafo real DSA', () => {
  const topicId = 'dsa.two-pointers'
  const confirmation = completionConfirmation(topicId)
  const records = [
    confirmation,
    topicRecord(topicId, 'Em andamento', { completionConfirmationId: confirmation.id }),
    topicRecord('dsa.array', 'Concluído'),
    topicRecord('dsa.string', 'Concluído'),
    topicRecord('dsa.big-o', 'Concluído'),
  ]
  const conflict = findCompletionConflicts(records).find(({ topicId: id }) => id === topicId)
  assert.ok(conflict)
  const preview = planCompletionRepair({
    records, conflict, decision: 'restaurar_conclusao', now: NOW, today: TODAY,
    newDecisionId: () => `${completionRepairRecordPrefix}shared-prerequisites`,
  })
  assert.equal(preview.put?.data.status, 'Concluído')
})

test('reparo continua recusando pré-requisito pendente e ciclo real', () => {
  const topicId = 'dsa.two-pointers'
  const confirmation = completionConfirmation(topicId)
  const makeRecords = (statuses) => [
    confirmation,
    topicRecord(topicId, 'Em andamento', { completionConfirmationId: confirmation.id }),
    ...Object.entries(statuses).map(([id, status]) => topicRecord(id, status)),
  ]
  const conflict = (records) => findCompletionConflicts(records).find(({ topicId: id }) => id === topicId)
  const pendingRecords = makeRecords({
    'dsa.array': 'Em andamento',
    'dsa.string': 'Concluído',
    'dsa.big-o': 'Concluído',
  })
  assert.throws(() => planCompletionRepair({
    records: pendingRecords, conflict: conflict(pendingRecords), decision: 'restaurar_conclusao', now: NOW, today: TODAY,
    newDecisionId: () => `${completionRepairRecordPrefix}pending-prerequisite`,
  }), /pré-requisitos atuais/)

  const twoPointers = findStudyTopic(topicId).topic
  const array = findStudyTopic('dsa.array').topic
  const bigO = findStudyTopic('dsa.big-o').topic
  const originalPrerequisites = [twoPointers.prerequisites, array.prerequisites, bigO.prerequisites]
  try {
    twoPointers.prerequisites = ['dsa.array']
    array.prerequisites = ['dsa.big-o']
    bigO.prerequisites = ['dsa.array']
    const cycleRecords = makeRecords({ 'dsa.array': 'Concluído', 'dsa.big-o': 'Concluído' })
    assert.throws(() => planCompletionRepair({
      records: cycleRecords, conflict: conflict(cycleRecords), decision: 'restaurar_conclusao', now: NOW, today: TODAY,
      newDecisionId: () => `${completionRepairRecordPrefix}real-cycle`,
    }), /pré-requisitos atuais/)
  } finally {
    twoPointers.prerequisites = originalPrerequisites[0]
    array.prerequisites = originalPrerequisites[1]
    bigO.prerequisites = originalPrerequisites[2]
  }
})

test('conflitos validam o vínculo exato entre tópico e confirmação', () => {
  const topicA = HTTP
  const topicB = BASICO
  const validA = completionConfirmation(topicA, 'valid-a')
  const validTopicA = topicRecord(topicA, 'Concluído', { completionConfirmationId: validA.id })
  assert.deepEqual(findCompletionConflicts([validA, validTopicA]), [])

  const validB = completionConfirmation(topicB, 'valid-b')
  const validTopicB = topicRecord(topicB, 'Concluído', { completionConfirmationId: validB.id })
  const crossLinkedA = topicRecord(topicA, 'Concluído', { completionConfirmationId: validB.id })
  const crossTopicConflict = findCompletionConflicts([validB, validTopicB, crossLinkedA])
    .find(({ topicId }) => topicId === topicA)
  assert.equal(crossTopicConflict?.kind, 'confirmacao_nao_recebida')
  assert.equal(crossTopicConflict?.issue, 'topico_divergente')

  const missingId = `topic-completion:${topicA}:missing`
  const danglingTopic = topicRecord(topicA, 'Concluído', { completionConfirmationId: missingId })
  const missingConflict = findCompletionConflicts([danglingTopic]).find(({ topicId }) => topicId === topicA)
  assert.equal(missingConflict?.kind, 'confirmacao_nao_recebida')
  assert.equal(missingConflict?.confirmationIds[0], missingId)

  const inconsistentConfirmation = completionConfirmation(topicA, 'wrong-topic', { topicId: topicB })
  const inconsistentTopic = topicRecord(topicA, 'Concluído', { completionConfirmationId: inconsistentConfirmation.id })
  const invalidConflict = findCompletionConflicts([inconsistentConfirmation, inconsistentTopic])
    .find(({ topicId }) => topicId === topicA)
  assert.equal(invalidConflict?.issue, 'confirmacao_invalida')

  const emptyIdConfirmation = completionConfirmation(topicA, '')
  const emptyIdTopic = topicRecord(topicA, 'Concluído', { completionConfirmationId: emptyIdConfirmation.id })
  const emptyIdConflict = findCompletionConflicts([emptyIdConfirmation, emptyIdTopic])
    .find(({ topicId }) => topicId === topicA)
  assert.equal(emptyIdConflict?.issue, 'confirmacao_invalida')

  const wrongTopicRecordId = { ...validTopicA, id: `roadmap-topic:${topicB}` }
  const recordConflict = findCompletionConflicts([validA, wrongTopicRecordId])
    .find(({ topicId, issue }) => topicId === topicA && issue === 'registro_inconsistente')
  assert.ok(recordConflict)
})

test('decisão de reparo resolve o conflito sem apagar confirmações e preserva decisões na sincronização', () => {
  const topicId = HTTP
  const confirmation = { id: `topic-completion:${topicId}:x`, type: 'session', title: 'confirmação', data: { kind: 'topicCompletionConfirmation', topicId, confirmedByUser: 'true', confirmedAt: NOW, evaluatorVersion: '1', criteriaSetId: 'aaaaaaaaaaaaaa' }, createdAt: NOW, updatedAt: NOW }
  const topic = topicRecord(topicId, 'Em andamento', { completionConfirmationId: confirmation.id })
  const decision = { id: `${completionRepairRecordPrefix}x`, type: 'session', title: 'decisão', data: { kind: completionRepairRecordKind, topicId, conflictKind: 'confirmado_sem_conclusao', confirmationIds: JSON.stringify([confirmation.id]), confirmedAt: NOW, confirmedByUser: 'true', topicUpdatedAt: topic.updatedAt, decision: 'manter_status_atual', statusBefore: 'Em andamento', statusAfter: 'Em andamento' }, createdAt: NOW, updatedAt: NOW }
  const records = [confirmation, topic]
  assert.equal(findCompletionConflicts(records).length, 1)
  assert.equal(unresolvedCompletionConflicts(records).length, 1)
  assert.equal(findCompletionConflicts([...records, decision]).length, 0)
  assert.equal(unresolvedCompletionConflicts([...records, decision]).length, 0)
  assert.ok(validateStudyRecords([...records, decision]), 'confirmação e decisão continuam válidas')

  const laterConfirmation = { ...confirmation, id: `topic-completion:${topicId}:y` }
  assert.equal(findCompletionConflicts([...records, decision, laterConfirmation]).length, 1, 'decisão antiga não oculta confirmação posterior')
  const changedStatus = { ...topic, data: { ...topic.data, status: 'Disponível' } }
  assert.equal(findCompletionConflicts([confirmation, changedStatus, decision]).length, 1, 'decisão antiga não cobre um status diferente')
  const restoredAfterSnapshot = { ...topic, data: { ...topic.data, status: 'Concluído' } }
  const changedAgain = { ...topic, data: { ...topic.data, status: 'Em andamento' }, updatedAt: '2026-01-02T00:00:00.000Z' }
  assert.equal(findCompletionConflicts([confirmation, changedAgain, decision]).length, 1, 'decisão antiga não cobre rebaixamento após restauração')
  assert.equal(findCompletionConflicts([confirmation, restoredAfterSnapshot, decision]).length, 0)

  const missingId = `topic-completion:${topicId}:missing`
  const danglingTopic = { ...topic, data: { ...topic.data, completionConfirmationId: missingId } }
  const wrongType = { ...confirmation, id: missingId, type: 'review' }
  assert.equal(findCompletionConflicts([danglingTopic, wrongType]).length, 1, 'ID ocupado por outro tipo não é confirmação válida')

  const invalidDecision = { ...decision, data: { ...decision.data, confirmedByUser: 'false' } }
  assert.equal(findCompletionConflicts([...records, invalidDecision]).length, 1, 'decisão não aprovada não resolve conflito')
})

test('conclusão manual é separada das evidências e exige confirmação da usuária', async () => {
  const catalogSource = await readFile(new URL('../src/StudyCatalogWorkspace.tsx', import.meta.url), 'utf8')
  assert.match(catalogSource, /Conclusão manual de/)
  assert.match(catalogSource, /separada das evidências v3/)
  assert.match(catalogSource, /saveCatalogTopicStatus/)
  const manualBlock = catalogSource.slice(
    catalogSource.indexOf('async function updateStatus'),
    catalogSource.indexOf('async function previewCompletion'),
  )
  assert.doesNotMatch(manualBlock, /confirmTopicCompletion|previewTopicCompletion/)
})

test('rebaixamento exige confirmação explícita antes de alterar um tópico concluído', async () => {
  const catalogSource = await readFile(new URL('../src/StudyCatalogWorkspace.tsx', import.meta.url), 'utf8')
  const databaseSource = await readFile(new URL('../src/studyDatabase.ts', import.meta.url), 'utf8')
  assert.match(catalogSource, /Rebaixamento cancelado/)
  assert.match(catalogSource, /Você está rebaixando/)
  assert.match(databaseSource, /Rebaixar um tópico concluído exige aviso e confirmação explícita/)
  assert.match(databaseSource, /approvedReclassification/)
})

test('contador de sessões continua limitado aos IDs chat-session e não mistura registros v3', async () => {
  const appSource = await readFile(new URL('../src/App.tsx', import.meta.url), 'utf8')
  assert.match(appSource, /const sessionCount = records\.filter\(\(\{ type, id, data \}\) => type === 'session' && id === `chat-session:\$\{data\.sessionId\}`\)\.length/)
  assert.match(appSource, /const reportRecords = records\.filter\(\(\{ id \}\) => id\.startsWith\('gemini-report:'\)\)/)
  assert.match(appSource, /const validReportIds = new Set\(loadStoredReports\(records\)\.entries\.keys\(\)\)/)
  assert.match(appSource, /Relatórios v3 inválidos preservados/)
  assert.match(appSource, /const confirmationCount = records\.filter\(\(\{ id \}\) => id\.startsWith\('topic-completion:'\)\)\.length/)
})

test('falha ao carregar conflitos é explícita e pode ser tentada novamente', async () => {
  const settingsSource = await readFile(new URL('../src/StudyWorkspace.tsx', import.meta.url), 'utf8')
  assert.match(settingsSource, /setCompletionConflictError\(error instanceof Error \? error\.message/)
  assert.match(settingsSource, /role="alert"/)
  assert.match(settingsSource, /Tentar novamente/)
  assert.doesNotMatch(settingsSource, /\.catch\(\(\) => \{ if \(active\) setCompletionConflicts\(\[\]\) \}\)/)
})

test('relatórios com fingerprint inválido são identificados como preservados e excluídos da evidência', async () => {
  const settingsSource = await readFile(new URL('../src/StudyWorkspace.tsx', import.meta.url), 'utf8')
  const appSource = await readFile(new URL('../src/App.tsx', import.meta.url), 'utf8')
  assert.match(settingsSource, /loadStoredReports\(records\)\.entries\.keys\(\)/)
  assert.match(settingsSource, /Registro v3 inválido — preservado e não usado como evidência/)
  assert.match(appSource, /Relatórios v3 inválidos preservados/)
})

test('interface v3 expõe painel de evidências, prévias, conflitos e histórico sem gravação implícita', async () => {
  const catalogSource = await readFile(new URL('../src/StudyCatalogWorkspace.tsx', import.meta.url), 'utf8')
  const settingsSource = await readFile(new URL('../src/StudyWorkspace.tsx', import.meta.url), 'utf8')
  const appSource = await readFile(new URL('../src/App.tsx', import.meta.url), 'utf8')

  assert.match(catalogSource, /Evidências do tópico · somente leitura/)
  assert.match(catalogSource, /previewTopicCompletion/)
  assert.match(catalogSource, /confirmTopicCompletion/)
  assert.match(settingsSource, /relatório v3/i)
  assert.match(settingsSource, /previewStudyReport/)
  assert.match(settingsSource, /importStudyReport/)
  assert.match(settingsSource, /listCompletionRepairs/)
  assert.match(settingsSource, /Relatórios e confirmações/)
  assert.match(settingsSource, /Registro v3 inválido — preservado e não usado como evidência/)
  assert.match(settingsSource, /Tentar novamente/)
  assert.match(settingsSource, /completionRepairDatabase/)
  assert.match(settingsSource, /Restaurar conclusão/)
  assert.match(settingsSource, /Manter status atual/)
  assert.match(appSource, /Relatórios v3/)
  assert.match(appSource, /Confirmações de conclusão/)
  const catalogSourceText = catalogSource
  assert.match(catalogSourceText, /Conclusão manual/)
  assert.match(catalogSourceText, /Rebaixamento cancelado/)
})
