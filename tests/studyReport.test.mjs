import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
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
const profiles = await load('../src/topicEvidenceProfiles.ts')
const evidence = await load('../src/learningEvidence.ts', [
  ['./studyData', data.url],
  ['./studyCatalog', catalog.url],
  ['./topicEvidenceProfiles', profiles.url],
])
const { module: reportApi } = await load('../src/studyReport.ts', [
  ['./studyData', data.url],
  ['./studyCatalog', catalog.url],
  ['./learningEvidence', evidence.url],
])
const {
  validateStudyReport, parseStudyReportJson, computeReportFingerprint, canonicalStudyReportContent,
  reportHelpLevels, studyReportLimits,
} = reportApi

const NOW = new Date('2026-11-18T12:00:00-03:00')
const example = JSON.parse(await readFile(new URL('../integracao/entrada-gemini-v3.exemplo.json', import.meta.url), 'utf8'))
const clone = () => structuredClone(example)
const validate = (value, options = {}) => validateStudyReport(value, { now: NOW, ...options })

test('lista de níveis de ajuda do contrato v3 é a mesma do dashboard', () => {
  assert.deepEqual([...reportHelpLevels], [...data.module.helpLevels])
})

test('exemplo oficial v3 é válido', () => {
  const report = validate(clone())
  assert.equal(report.schema_version, 3)
  assert.ok(report.studies.length >= 1)
})

test('o JSON Schema documenta os mesmos campos que o validador exige', async () => {
  const schema = JSON.parse(await readFile(new URL('../integracao/schemas/study-report-v3.schema.json', import.meta.url), 'utf8'))
  assert.deepEqual([...schema.required].sort(), Object.keys(example).sort().filter(k => k !== 'session'))
  assert.equal(schema.additionalProperties, false)
  const study = schema.properties.studies.items
  assert.deepEqual([...study.required].sort(), Object.keys(example.studies[0]).sort())
  assert.deepEqual([...study.properties.exercises.items.required].sort(), Object.keys(example.studies[0].exercises[0]).sort())
  assert.deepEqual([...study.properties.demonstrations.items.required].sort(), Object.keys(example.studies[0].demonstrations[0]).sort())
  assert.deepEqual(study.properties.exercises.items.properties.help_level.enum.filter(Boolean), [...reportHelpLevels])
})

const rejects = (mutate, pattern, options) => {
  const value = clone()
  mutate(value)
  assert.throws(() => validate(value, options), pattern)
}

test('estrutura: campos desconhecidos, ausentes e versão errada são recusados', () => {
  rejects((v) => { v.extra = 1 }, /desconhecido/)
  rejects((v) => { delete v.notes }, /obrigatório/)
  rejects((v) => { v.studies[0].exercises[0].bonus = true }, /desconhecido/)
  rejects((v) => { v.schema_version = 2 }, /schema_version 3/)
  rejects((v) => { v.report_id = 'abc' }, /UUID/)
})

test('datas: fuso obrigatório, fim depois do início, sem futuro, duração coerente', () => {
  rejects((v) => { v.session.started_at = '2026-11-16T19:00:00' }, /fuso horário/)
  rejects((v) => { v.session.ended_at = v.session.started_at }, /posterior/)
  rejects((v) => { v.session.started_at = '2026-02-30T19:00:00-03:00' }, /data ISO/)
  rejects((v) => { v.session.duration_minutes = 0 }, /duration_minutes/)
  rejects((v) => { v.session.duration_minutes = 600 }, /exceder o intervalo/)
  assert.throws(() => validate(clone(), { now: new Date('2026-11-01T00:00:00Z') }), /futuro/)
})

test('catálogo: tópico, matéria, subtópico e título precisam bater', () => {
  rejects((v) => { v.studies[0].topic_id = 'nao.existe' }, /não existe/)
  rejects((v) => { v.studies[0].subject_id = 'web.vite' }, /subject_id/)
  rejects((v) => { v.studies[0].subtopics[0].title = 'outro título' }, /não corresponde/)
  rejects((v) => { v.studies[0].subtopics[0].id = 'web.vite.dev-server.1' }, /não pertence/)
  rejects((v) => { v.next_step = { topic_id: 'nao.existe', description: 'x' } }, /next_step/)
  const value = clone()
  value.studies[0].subtopics[0].title = `  ${value.studies[0].subtopics[0].title.toUpperCase()} `
  validate(value)
})

test('exercícios: coerência entre tentativa, resultado e ajuda', () => {
  rejects((v) => { Object.assign(v.studies[0].exercises[0], { attempted: false }) }, /não tentado/)
  rejects((v) => { Object.assign(v.studies[0].exercises[0], { result: 'nao_tentado' }) }, /precisa de um resultado/)
  rejects((v) => { Object.assign(v.studies[0].exercises[0], { help_level: null }) }, /help_level/)
  rejects((v) => { Object.assign(v.studies[0].exercises[0], { attempted: false, result: 'nao_tentado', help_level: 'Independente' }) }, /null/)
  rejects((v) => { v.studies[0].exercises[1].id = v.studies[0].exercises[0].id }, /repete/)
  rejects((v) => { v.studies[0].exercises[0].id = 'id com espaço' }, /apenas letras/)
})

test('vínculos: exercício comum cobre no máximo 2 subtópicos e só subtópicos estudados', () => {
  const ids = example.studies[0].subtopics.map(({ id }) => id)
  rejects((v) => { v.studies[0].exercises[0].subtopics = [] }, /pelo menos um/)
  rejects((v) => { v.studies[0].exercises[0].subtopics = ids.slice(0, 3) }, /tarefa_integrada/)
  rejects((v) => { v.studies[0].exercises[0].criteria = ['web.fundamentos.http#c1'] }, /critério de conclusão/)
  rejects((v) => { v.studies[0].subtopics = v.studies[0].subtopics.slice(0, 1) }, /precisa constar/)
  rejects((v) => { Object.assign(v.studies[0].exercises[0], { kind: 'tarefa_integrada', subtopics: ids.slice(0, 1) }) }, /pelo menos 2/)
})

test('demonstrações: descrição mínima e "integrated" só em aplicação', () => {
  rejects((v) => { v.studies[0].demonstrations[0].description = 'curta' }, /pelo menos 40/)
  rejects((v) => { Object.assign(v.studies[0].demonstrations[0], { type: 'explicacao', integrated: true }) }, /integradas/)
})

test('modo histórico aceita relatório antigo com IDs que saíram do catálogo', () => {
  const value = clone()
  value.studies[0].topic_id = 'topico.removido'
  value.studies[0].subtopics[0].id = 'topico.removido.1'
  value.studies[0].exercises[0].criteria = ['topico.removido#c9']
  assert.throws(() => validate(value), /não existe/)
  const historical = validateStudyReport(value, { historical: true })
  assert.equal(historical.studies[0].topic_id, 'topico.removido')
  assert.deepEqual(historical.studies[0].exercises[0].criteria, ['topico.removido#c9'])
})

test('JSON: tamanho máximo e sintaxe inválida', () => {
  assert.throws(() => parseStudyReportJson('{', { now: NOW }), /JSON válido/)
  assert.throws(() => parseStudyReportJson(' '.repeat(studyReportLimits.maxBytes + 1), { now: NOW }), /excede 64 KB/)
  assert.equal(parseStudyReportJson(JSON.stringify(example), { now: NOW }).report_id, example.report_id)
})

test('impressão digital ignora report_id e muda com o conteúdo', async () => {
  const report = validate(clone())
  const sameContent = validate({ ...clone(), report_id: '11111111-2222-4333-8444-555555555555' })
  const changed = clone()
  changed.studies[0].exercises[0].result = 'parcial'
  const first = await computeReportFingerprint(report)
  assert.match(first, /^[0-9a-f]{64}$/)
  assert.equal(first, createHash('sha256').update(canonicalStudyReportContent(report), 'utf8').digest('hex'))
  assert.equal(await computeReportFingerprint(sameContent), first)
  assert.notEqual(await computeReportFingerprint(validate(changed)), first)
})

test('o exemplo produz o veredito esperado no avaliador', () => {
  const report = validate(clone())
  const evaluation = evidence.module.evaluateTopicEvidence({
    topicId: report.studies[0].topic_id, reports: [report], currentStatus: 'Em andamento', statusOf: () => 'Concluído',
  })
  assert.equal(evaluation.verdict, 'insuficiente')
  assert.deepEqual(evaluation.checklist.filter(({ met }) => !met).map(({ id }) => id), ['subtopicos', 'sucessos', 'dias'])
})

test('aliases Gemini mastery_evidence/completion_criteria_met/proposed_status são normalizados', () => {
  const input = clone()
  delete input.session
  const study = input.studies[0]
  study.mastery_evidence = ['Explicou métodos HTTP sem ajuda']
  study.completion_criteria_met = true
  study.proposed_status = study.suggested_status
  delete study.suggested_status
  const report = validate(input)
  assert.equal(report.session, undefined)
  assert.equal(report.studies[0].suggested_status, 'Em andamento')
  assert.match(report.studies[0].justification, /Evidência de domínio/)
  assert.match(report.studies[0].justification, /Critérios de conclusão atendidos/)
})

test('campo realmente desconhecido continua rejeitado', () => {
  const input = clone()
  input.studies[0].campo_inventado = 1
  assert.throws(() => validate(input), /desconhecido.*campo_inventado/)
})

test('demonstrations ausente é aceito como lista vazia', () => { const i=clone(); delete i.studies[0].demonstrations; assert.deepEqual(validate(i).studies[0].demonstrations, []) })
