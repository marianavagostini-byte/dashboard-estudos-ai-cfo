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

const catalog = await load('../src/studyCatalog.ts')
const profilesModule = await load('../src/topicEvidenceProfiles.ts')
const studyData = await load('../src/studyData.ts')
const evidence = await load('../src/learningEvidence.ts', [['./studyCatalog', catalog.url], ['./studyData', studyData.url], ['./topicEvidenceProfiles', profilesModule.url]])
const reportModule = await load('../src/studyReport.ts', [['./studyCatalog', catalog.url], ['./learningEvidence', evidence.url], ['./studyData', studyData.url]])

const { findStudyTopic } = catalog.module
const {
  evaluateTopicEvidence, getTopicEvidenceProfile, getTopicEvidenceTargets, levelMinimums,
  planTopicStatusChange, splitOfficialCriteria, validateTopicEvidenceProfiles, evaluatorVersion,
} = evidence.module
const { validateStudyReport } = reportModule.module
const { topicEvidenceProfiles, defaultEvidenceLevel } = profilesModule.module

const NOW = new Date('2026-12-31T23:00:00-03:00')
let reportCounter = 0
const explanationText = 'Explicou com as próprias palavras como o conceito funciona e quando usar.'

function subtopicsOf(topicId) {
  return findStudyTopic(topicId).topic.subtopics
}

/** Monta e valida um relatório v3 de um único tópico. */
function report(topicId, day, { exercises = [], demonstrations = [], coverage = 'praticado', suggested = 'Em andamento', historical = false } = {}) {
  reportCounter += 1
  const resolved = findStudyTopic(topicId)
  const subtopics = resolved.topic.subtopics
  const ids = new Set([...exercises.flatMap((item) => item.subtopics), ...demonstrations.flatMap((item) => item.subtopics)])
  const studied = subtopics.filter(({ id }) => ids.has(id))
  return validateStudyReport({
    schema_version: 3,
    report_id: `00000000-0000-4000-8000-${String(reportCounter).padStart(12, '0')}`,
    source: 'teste',
    session: { started_at: `2026-11-${day}T19:00:00-03:00`, ended_at: `2026-11-${day}T20:00:00-03:00`, duration_minutes: 60 },
    studies: [{
      subject_id: resolved.subject.id,
      topic_id: topicId,
      subtopics: (studied.length ? studied : subtopics.slice(0, 1)).map(({ id, title }) => ({ id, title, coverage })),
      content_studied: ['conteúdo'], consolidated: [], difficulties: [],
      exercises: exercises.map((item, index) => ({
        id: `ex${reportCounter}_${index}`, description: 'Exercício', attempted: item.result !== 'nao_tentado',
        result: item.result, help_level: item.result === 'nao_tentado' ? null : item.help, kind: item.kind ?? 'exercicio',
        subtopics: item.subtopics, criteria: item.criteria ?? [], notes: null,
      })),
      demonstrations: demonstrations.map((item) => ({
        type: item.type, description: explanationText, subtopics: item.subtopics, criteria: item.criteria ?? [], integrated: item.integrated ?? false,
      })),
      suggested_status: suggested,
      justification: 'Justificativa do relatório.',
    }],
    next_step: null,
    notes: [],
  }, { now: NOW, historical })
}

const HTTP = 'web.fundamentos.http'
const [s1, s2, s3] = subtopicsOf(HTTP).map(({ id }) => id)
const ok = (subtopic, help = 'Independente', extra = {}) => ({ result: 'acertou', help, subtopics: [subtopic], ...extra })

function evaluate(topicId, reports, options = {}) {
  return evaluateTopicEvidence({
    topicId, reports, currentStatus: options.currentStatus ?? 'Em andamento',
    statusOf: options.statusOf ?? (() => 'Concluído'), profiles: options.profiles,
  })
}

const item = (evaluation, id) => evaluation.checklist.find((entry) => entry.id === id)
const target = (evaluation, id) => evaluation.targets.find((entry) => entry.id === id)

function caseA() {
  return [
    report(HTTP, 10, {
      exercises: [ok(s1), ok(s2, 'Dica leve')],
      demonstrations: [{ type: 'explicacao', subtopics: [s1, s2] }],
    }),
    report(HTTP, 12, {
      exercises: [ok(s3)],
      demonstrations: [{ type: 'aplicacao', subtopics: [s3] }],
    }),
  ]
}

test('tópico sem perfil usa nível 2 provisório e subtópicos como critérios provisórios', () => {
  assert.equal(defaultEvidenceLevel, 2)
  assert.deepEqual(topicEvidenceProfiles, {})
  const profile = getTopicEvidenceProfile(HTTP)
  assert.equal(profile.level, 2)
  assert.equal(profile.provisionalLevel, true)
  const targets = getTopicEvidenceTargets(HTTP)
  assert.equal(targets.criteriaSource, 'provisorio')
  assert.equal(targets.provisionalCriteria, true)
  assert.deepEqual(targets.subtopics.map(({ id, provisional }) => [id, provisional]), [[s1, true], [s2, true], [s3, true]])
  assert.deepEqual(targets.criteria, [])
})

test('mínimos por nível seguem a decisão aprovada', () => {
  assert.deepEqual(levelMinimums[1], { successes: 2, independent: 1, explanations: 1, application: false, integratedApplication: false, distinctDays: 1, spacedReviewDays: null })
  assert.deepEqual(levelMinimums[2], { successes: 3, independent: 2, explanations: 1, application: true, integratedApplication: false, distinctDays: 2, spacedReviewDays: null })
  assert.deepEqual(levelMinimums[3], { successes: 4, independent: 3, explanations: 1, application: true, integratedApplication: true, distinctDays: 2, spacedReviewDays: 3 })
})

test('critérios oficiais são divididos por ";" e ganham IDs estáveis', () => {
  assert.deepEqual(splitOfficialCriteria('Distingue A de B; identifica C.'), ['Distingue A de B', 'identifica C'])
  const targets = getTopicEvidenceTargets('web.vite.dev-server')
  assert.equal(targets.criteriaSource, 'oficial')
  assert.equal(targets.provisionalCriteria, false)
  assert.deepEqual(targets.criteria.map(({ id }) => id), ['web.vite.dev-server#c1', 'web.vite.dev-server#c2'])
})

test('caso A: acertos distribuídos entre subtópicos tornam o tópico suficiente', () => {
  const evaluation = evaluate(HTTP, caseA())
  assert.equal(evaluation.verdict, 'suficiente')
  assert.equal(evaluation.eligibleForConfirmation, true)
  assert.ok(evaluation.checklist.every(({ met }) => met), JSON.stringify(evaluation.checklist))
  assert.equal(evaluation.counts.creditedSuccesses, 3)
  assert.equal(evaluation.counts.creditedIndependent, 2)
  assert.deepEqual(evaluation.evidenceDays, ['2026-11-10', '2026-11-12'])
  assert.equal(evaluation.evaluatorVersion, evaluatorVersion)
  assert.ok(evaluation.warnings.some((warning) => warning.startsWith('Nível provisório')))
  assert.ok(evaluation.warnings.some((warning) => warning.startsWith('Critérios provisórios')))
})

test('caso B: vários acertos no mesmo subtópico não comprovam o tópico inteiro', () => {
  const evaluation = evaluate(HTTP, [
    report(HTTP, 10, { exercises: [ok(s1), ok(s1)], demonstrations: [{ type: 'explicacao', subtopics: [s1] }] }),
    report(HTTP, 12, { exercises: [ok(s1), ok(s1)], demonstrations: [{ type: 'aplicacao', subtopics: [s1] }] }),
  ])
  assert.equal(evaluation.verdict, 'insuficiente')
  assert.equal(evaluation.counts.successes, 4)
  assert.equal(evaluation.counts.creditedSuccesses, 1)
  assert.equal(item(evaluation, 'sucessos').met, false)
  assert.equal(item(evaluation, 'subtopicos').met, false)
  assert.equal(target(evaluation, s2).state, 'sem_evidencia')
  assert.equal(target(evaluation, s3).state, 'sem_evidencia')
})

test('caso C: erro afeta só o subtópico ligado e não apaga as demais evidências', () => {
  const evaluation = evaluate(HTTP, [...caseA(), report(HTTP, 14, { exercises: [{ result: 'errou', help: 'Independente', subtopics: [s2] }] })])
  assert.equal(evaluation.verdict, 'insuficiente')
  assert.equal(target(evaluation, s2).state, 'falha_pendente')
  assert.equal(target(evaluation, s1).state, 'demonstrado')
  assert.equal(target(evaluation, s3).state, 'demonstrado')
  assert.equal(target(evaluation, s2).successes.length, 1, 'o sucesso anterior continua no histórico')
  const unmet = evaluation.checklist.filter(({ met }) => !met).map(({ id }) => id)
  assert.deepEqual(unmet, ['subtopicos'])
})

test('caso D: novo sucesso após o erro recupera o subtópico', () => {
  const evaluation = evaluate(HTTP, [
    ...caseA(),
    report(HTTP, 14, { exercises: [{ result: 'errou', help: 'Independente', subtopics: [s2] }] }),
    report(HTTP, 15, { exercises: [ok(s2, 'Dica leve')] }),
  ])
  assert.equal(evaluation.verdict, 'suficiente')
  assert.equal(target(evaluation, s2).state, 'demonstrado')
  assert.equal(target(evaluation, s2).successes.length, 2)
  assert.equal(target(evaluation, s2).failures.length, 1)
  assert.equal(evaluation.counts.successes, 4)
})

test('prática depois de um erro não recupera o subtópico', () => {
  const evaluation = evaluate(HTTP, [
    ...caseA(),
    report(HTTP, 14, { exercises: [{ result: 'errou', help: 'Independente', subtopics: [s2] }] }),
    report(HTTP, 15, { exercises: [{ result: 'parcial', help: 'Independente', subtopics: [s2] }, ok(s2, 'Orientação guiada')] }),
  ])
  assert.equal(target(evaluation, s2).state, 'falha_pendente')
  assert.equal(evaluation.verdict, 'insuficiente')
})

test('caso E: sugestão de conclusão do Gemini sem evidência suficiente gera aviso', () => {
  const evaluation = evaluate(HTTP, [report(HTTP, 10, {
    exercises: [ok(s1), ok(s2), ok(s3)],
    demonstrations: [{ type: 'explicacao', subtopics: [s1] }, { type: 'aplicacao', subtopics: [s2] }],
    suggested: 'Concluído',
  })])
  assert.equal(evaluation.verdict, 'insuficiente')
  assert.deepEqual(evaluation.checklist.filter(({ met }) => !met).map(({ id }) => id), ['dias'])
  assert.equal(evaluation.geminiSuggestion, 'Concluído')
  assert.ok(evaluation.warnings.includes('O Gemini sugeriu conclusão, mas as evidências ainda não são suficientes.'))
})

test('caso F: acertos com muita ajuda contam só como prática', () => {
  const evaluation = evaluate(HTTP, [
    report(HTTP, 10, { exercises: [ok(s1, 'Apoio completo'), ok(s2, 'Apoio completo')], demonstrations: [{ type: 'explicacao', subtopics: [s1] }] }),
    report(HTTP, 12, { exercises: [ok(s3, 'Orientação guiada')], demonstrations: [{ type: 'aplicacao', subtopics: [s3] }] }),
  ])
  assert.equal(evaluation.verdict, 'insuficiente')
  assert.equal(evaluation.counts.successes, 0)
  for (const id of [s1, s2, s3]) assert.equal(target(evaluation, id).state, 'em_pratica')
})

test('exercício não tentado não conta como evidência', () => {
  const evaluation = evaluate(HTTP, [report(HTTP, 10, { exercises: [{ result: 'nao_tentado', subtopics: [s1] }] })])
  assert.deepEqual(evaluation.evidenceIds.filter((id) => id.includes(':ex')), [])
  assert.equal(target(evaluation, s1).state, 'sem_evidencia')
})

test('exercício ligado a dois subtópicos é creditado uma única vez', () => {
  const evaluation = evaluate(HTTP, [
    report(HTTP, 10, { exercises: [{ result: 'acertou', help: 'Independente', subtopics: [s1, s2] }], demonstrations: [{ type: 'explicacao', subtopics: [s1] }] }),
    report(HTTP, 12, { exercises: [ok(s3)], demonstrations: [{ type: 'aplicacao', subtopics: [s3] }] }),
  ])
  assert.equal(target(evaluation, s1).state, 'demonstrado')
  assert.equal(target(evaluation, s2).state, 'demonstrado')
  assert.equal(evaluation.counts.creditedSuccesses, 2)
  assert.equal(evaluation.verdict, 'insuficiente')
})

test('nível 3 exige tarefa integrada e revisão espaçada de pelo menos três dias', () => {
  const profiles = { [HTTP]: { scores: { natureza: 2, integracao: 3, transferencia: 2 }, rationale: 'Teste de nível três para HTTP.', classifiedAt: '2026-11-18' } }
  const base = [
    report(HTTP, 10, { exercises: [ok(s1), ok(s2)], demonstrations: [{ type: 'explicacao', subtopics: [s1, s2] }] }),
    report(HTTP, 11, { exercises: [ok(s3), ok(s1, 'Dica leve')], demonstrations: [{ type: 'aplicacao', subtopics: [s3], integrated: false }] }),
  ]
  let evaluation = evaluate(HTTP, base, { profiles })
  assert.equal(evaluation.level, 3)
  assert.equal(evaluation.provisionalLevel, false)
  assert.deepEqual(evaluation.checklist.filter(({ met }) => !met).map(({ id }) => id), ['aplicacao', 'revisao'])

  const earlyReview = report(HTTP, 12, {
    coverage: 'revisado',
    exercises: [{ result: 'acertou', help: 'Independente', kind: 'tarefa_integrada', subtopics: [s1, s2, s3] }],
  })
  evaluation = evaluate(HTTP, [...base, earlyReview], { profiles })
  assert.equal(item(evaluation, 'aplicacao').met, true)
  assert.equal(item(evaluation, 'revisao').met, false, 'revisão dois dias depois não basta')

  const spacedReview = report(HTTP, 13, { coverage: 'revisado', exercises: [ok(s2, 'Dica leve')] })
  evaluation = evaluate(HTTP, [...base, earlyReview, spacedReview], { profiles })
  assert.equal(evaluation.verdict, 'suficiente', JSON.stringify(evaluation.checklist))

  const unrelatedReview = report(HTTP, 13, { exercises: [ok(s2, 'Dica leve')] })
  unrelatedReview.studies[0].subtopics.push({
    id: s1,
    title: subtopicsOf(HTTP).find(({ id }) => id === s1).title,
    coverage: 'revisado',
  })
  evaluation = evaluate(HTTP, [...base, earlyReview, unrelatedReview], { profiles })
  assert.equal(item(evaluation, 'revisao').met, false, 'o sucesso precisa estar ligado ao subtópico revisado')
})

test('nível 1 aceita evidências em um único dia', () => {
  const profiles = { [HTTP]: { scores: { natureza: 1, integracao: 1, transferencia: 1 }, rationale: 'Teste de nível um para HTTP.', classifiedAt: '2026-11-18' } }
  const evaluation = evaluate(HTTP, [report(HTTP, 10, {
    exercises: [ok(s1), ok(s2, 'Dica leve'), ok(s3, 'Dica leve')],
    demonstrations: [{ type: 'explicacao', subtopics: [s1] }],
  })], { profiles })
  assert.equal(evaluation.level, 1)
  assert.equal(evaluation.verdict, 'suficiente', JSON.stringify(evaluation.checklist))
  assert.equal(item(evaluation, 'aplicacao'), undefined)
})

test('poucos pré-requisitos não rebaixam o nível: a nota máxima da rubrica decide', () => {
  const profiles = { [HTTP]: { scores: { natureza: 1, integracao: 1, transferencia: 3 }, rationale: 'Transferência para projeto real.', classifiedAt: '2026-11-18' } }
  assert.equal(getTopicEvidenceProfile(HTTP, profiles).level, 3)
})

test('critérios oficiais precisam de evidência própria além dos subtópicos', () => {
  const VITE = 'web.vite.dev-server'
  const [v1, v2, v3] = subtopicsOf(VITE).map(({ id }) => id)
  const reports = [
    report(VITE, 10, {
      exercises: [ok(v1, 'Independente', { criteria: [`${VITE}#c1`] }), ok(v2, 'Dica leve')],
      demonstrations: [{ type: 'explicacao', subtopics: [v1], criteria: [`${VITE}#c1`] }],
    }),
    report(VITE, 12, { exercises: [ok(v3)], demonstrations: [{ type: 'aplicacao', subtopics: [v3] }] }),
  ]
  let evaluation = evaluate(VITE, reports)
  assert.equal(evaluation.provisionalCriteria, false)
  assert.equal(item(evaluation, 'criterios').met, false)
  assert.equal(target(evaluation, `${VITE}#c2`).state, 'sem_evidencia')
  assert.equal(evaluation.verdict, 'insuficiente')

  evaluation = evaluate(VITE, [...reports, report(VITE, 13, { exercises: [ok(v3, 'Independente', { criteria: [`${VITE}#c2`] })] })])
  assert.equal(evaluation.verdict, 'suficiente', JSON.stringify(evaluation.checklist))
})

test('pré-requisitos não concluídos bloqueiam a elegibilidade', () => {
  const TOPIC = 'web.javascript.estruturas'
  const [a, b, c] = subtopicsOf(TOPIC).map(({ id }) => id)
  const reports = [
    report(TOPIC, 10, { exercises: [ok(a), ok(b)], demonstrations: [{ type: 'explicacao', subtopics: [a] }] }),
    report(TOPIC, 12, { exercises: [ok(c)], demonstrations: [{ type: 'aplicacao', subtopics: [c] }] }),
  ]
  const blocked = evaluate(TOPIC, reports, { statusOf: () => 'Em andamento' })
  assert.equal(blocked.verdict, 'insuficiente')
  assert.match(item(blocked, 'prerequisitos').detail, /web\.javascript\.basico/)
  assert.equal(evaluate(TOPIC, reports).verdict, 'suficiente')
})

test('avaliação é determinística e independe da ordem de entrada', () => {
  const reports = [...caseA(), report(HTTP, 14, { exercises: [{ result: 'errou', help: 'Independente', subtopics: [s2] }] })]
  const first = evaluate(HTTP, reports)
  assert.deepEqual(evaluate(HTTP, [...reports].reverse()), first)
  assert.deepEqual(evaluate(HTTP, [reports[1], reports[2], reports[0]]), first)
  assert.match(first.criteriaSetId, /^[0-9a-f]{14}$/)
})

test('tópico já concluído não é rebaixado e recomenda revisão após falha', () => {
  const evaluation = evaluate(HTTP, [...caseA(), report(HTTP, 14, { exercises: [{ result: 'errou', help: 'Independente', subtopics: [s1] }] })], { currentStatus: 'Concluído' })
  assert.equal(evaluation.verdict, 'ja_concluido')
  assert.equal(evaluation.eligibleForConfirmation, false)
  assert.ok(evaluation.warnings.some((warning) => warning.includes('revisão recomendada')))
  assert.deepEqual(planTopicStatusChange({ currentStatus: 'Concluído', evaluation, suggestedStatus: 'Em andamento', userConfirmedCompletion: false }).status, null)
})

test('critérios específicos com supersedes reaproveitam evidências antigas; sem mapeamento ficam preservadas', () => {
  const VITE = 'web.vite.dev-server'
  const [v1] = subtopicsOf(VITE).map(({ id }) => id)
  const old = report(VITE, 10, { exercises: [ok(v1, 'Independente', { criteria: [`${VITE}#c1`] })] })
  const mapped = { [VITE]: {
    scores: { natureza: 2, integracao: 2, transferencia: 2 }, rationale: 'Critérios revisados para o Vite.', classifiedAt: '2026-11-18',
    criteria: [{ id: `${VITE}#dev-vs-build`, text: 'Distingue dev de build', supersedes: [`${VITE}#c1`] }, { id: `${VITE}#porta`, text: 'Identifica a porta' }],
  } }
  validateTopicEvidenceProfiles(mapped)
  let evaluation = evaluate(VITE, [old], { profiles: mapped })
  assert.equal(evaluation.criteriaSource, 'especifico')
  assert.equal(target(evaluation, `${VITE}#dev-vs-build`).state, 'demonstrado')
  assert.deepEqual(evaluation.unmatchedEvidence, [])

  const unmapped = { [VITE]: { ...mapped[VITE], criteria: [{ id: `${VITE}#novo`, text: 'Critério novo' }] } }
  evaluation = evaluate(VITE, [old], { profiles: unmapped })
  assert.equal(target(evaluation, `${VITE}#novo`).state, 'sem_evidencia')
  assert.equal(evaluation.unmatchedEvidence.length, 1)
  assert.match(evaluation.unmatchedEvidence[0], /#c1$/)
  assert.equal(evaluation.evidenceIds.length, 1, 'a evidência continua registrada')
  assert.notEqual(evaluation.criteriaSetId, evaluate(VITE, [old], { profiles: mapped }).criteriaSetId)
})

test('validação da tabela de perfis recusa entradas incoerentes', () => {
  validateTopicEvidenceProfiles()
  const valid = { scores: { natureza: 1, integracao: 2, transferencia: 1 }, rationale: 'Justificativa suficiente.', classifiedAt: '2026-11-18' }
  assert.throws(() => validateTopicEvidenceProfiles({ 'nao.existe': valid }), /inexistente/)
  assert.throws(() => validateTopicEvidenceProfiles({ [HTTP]: { ...valid, scores: { ...valid.scores, natureza: 4 } } }), /natureza/)
  assert.throws(() => validateTopicEvidenceProfiles({ [HTTP]: { ...valid, rationale: '' } }), /justificativa/)
  assert.throws(() => validateTopicEvidenceProfiles({ [HTTP]: { ...valid, classifiedAt: '18/11/2026' } }), /classifiedAt/)
  assert.throws(() => validateTopicEvidenceProfiles({ [HTTP]: { ...valid, criteria: [{ id: 'outro#x', text: 'x' }] } }), /deve começar/)
})

test('plano de status: conclusão só com veredito suficiente e confirmação explícita', () => {
  const sufficient = evaluate(HTTP, caseA(), { currentStatus: 'Disponível' })
  const insufficient = evaluate(HTTP, caseA().slice(0, 1), { currentStatus: 'Disponível' })
  assert.deepEqual(planTopicStatusChange({ currentStatus: 'Disponível', evaluation: sufficient, suggestedStatus: 'Concluído', userConfirmedCompletion: false }).status, 'Em andamento')
  assert.equal(planTopicStatusChange({ currentStatus: 'Disponível', evaluation: sufficient, suggestedStatus: 'Concluído', userConfirmedCompletion: true }).status, 'Concluído')
  assert.throws(() => planTopicStatusChange({ currentStatus: 'Disponível', evaluation: insufficient, suggestedStatus: 'Concluído', userConfirmedCompletion: true }), /veredito suficiente/)
  assert.equal(planTopicStatusChange({ currentStatus: 'Disponível', evaluation: insufficient, suggestedStatus: 'manter', userConfirmedCompletion: false }).status, null)
  assert.equal(planTopicStatusChange({ currentStatus: 'Em andamento', evaluation: insufficient, suggestedStatus: 'Em andamento', userConfirmedCompletion: false }).status, null)
  assert.equal(planTopicStatusChange({ currentStatus: 'Bloqueado', evaluation: insufficient, suggestedStatus: 'Em andamento', userConfirmedCompletion: false }).status, 'Em andamento')
})
