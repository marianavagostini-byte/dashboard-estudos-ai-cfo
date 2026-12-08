/*
 * Avaliador de evidências de aprendizagem (importador v3).
 *
 * Funções puras e determinísticas: recebem os relatórios já validados, o perfil do
 * tópico e o status dos pré-requisitos, e devolvem um veredito com checklist. Nada é
 * gravado aqui. O Gemini apenas registra evidências e sugere; o veredito é sempre
 * calculado por este módulo, e a conclusão depende ainda da confirmação da usuária.
 */
import { findStudyTopic, type TopicStatus } from './studyCatalog'
import { isFreeTopicId } from './studyData'
import {
  defaultEvidenceLevel,
  defaultLevelRationale,
  topicEvidenceProfiles,
  type EvidenceLevel,
  type TopicEvidenceProfile,
} from './topicEvidenceProfiles'
import type { StudyReport } from './studyReport'

export const evaluatorVersion = '1'

export interface LevelMinimums {
  /** Sucessos (acertou com ajuda até "Dica leve"), creditados com distribuição entre subtópicos. */
  successes: number
  /** Dos sucessos, quantos sem ajuda ("Independente"), também distribuídos. */
  independent: number
  /** Demonstrações de explicação. */
  explanations: number
  /** Exige demonstração de aplicação. */
  application: boolean
  /** A aplicação precisa ser uma tarefa integrada. */
  integratedApplication: boolean
  /** Dias diferentes com evidência. */
  distinctDays: number
  /** Revisão com sucesso, pelo menos N dias após o primeiro dia de evidência (null = não exige). */
  spacedReviewDays: number | null
}

export const levelMinimums: Readonly<Record<EvidenceLevel, LevelMinimums>> = {
  1: { successes: 2, independent: 1, explanations: 1, application: false, integratedApplication: false, distinctDays: 1, spacedReviewDays: null },
  2: { successes: 3, independent: 2, explanations: 1, application: true, integratedApplication: false, distinctDays: 2, spacedReviewDays: null },
  3: { successes: 4, independent: 3, explanations: 1, application: true, integratedApplication: true, distinctDays: 2, spacedReviewDays: 3 },
}

/** Ajudas que permitem que um acerto conte como sucesso. */
const successHelpLevels = new Set(['Independente', 'Dica leve'])

export interface EvidenceTarget {
  id: string
  kind: 'subtopico' | 'criterio'
  text: string
  /** Critério provisório: subtópico usado como critério porque o tópico não tem critério oficial. */
  provisional: boolean
  /** IDs anteriores cujas evidências contam para este alvo. */
  supersedes: readonly string[]
}

export interface TopicEvidenceTargets {
  subtopics: EvidenceTarget[]
  criteria: EvidenceTarget[]
  /** true quando o tópico não tem critério oficial nem específico: os subtópicos são critérios provisórios. */
  provisionalCriteria: boolean
  criteriaSource: 'especifico' | 'oficial' | 'provisorio'
}

export interface ResolvedEvidenceProfile {
  level: EvidenceLevel
  provisionalLevel: boolean
  rationale: string
  minimums: LevelMinimums
}

function levelFromProfile(profile: TopicEvidenceProfile): EvidenceLevel {
  const { natureza, integracao, transferencia } = profile.scores
  return Math.max(natureza, integracao, transferencia) as EvidenceLevel
}

export function getTopicEvidenceProfile(
  topicId: string,
  profiles: Readonly<Record<string, TopicEvidenceProfile>> = topicEvidenceProfiles,
): ResolvedEvidenceProfile {
  const profile = profiles[topicId]
  if (!profile) {
    return { level: defaultEvidenceLevel, provisionalLevel: true, rationale: defaultLevelRationale, minimums: levelMinimums[defaultEvidenceLevel] }
  }
  const level = levelFromProfile(profile)
  return { level, provisionalLevel: false, rationale: profile.rationale, minimums: levelMinimums[level] }
}

/** Divide o texto oficial de critérios em itens verificáveis (separados por ";"). */
export function splitOfficialCriteria(text: string | undefined): string[] {
  if (!text) return []
  return text.split(';').map((item) => item.trim().replace(/\.$/, '').trim()).filter(Boolean)
}

export function getTopicEvidenceTargets(
  topicId: string,
  profiles: Readonly<Record<string, TopicEvidenceProfile>> = topicEvidenceProfiles,
): TopicEvidenceTargets {
  const resolved = findStudyTopic(topicId)
  if (!resolved) throw new Error(`O tópico ${topicId} não existe no catálogo atual.`)
  const custom = profiles[topicId]?.criteria ?? []
  const official = splitOfficialCriteria(resolved.topic.completionCriteria)
  const criteriaSource: TopicEvidenceTargets['criteriaSource'] = custom.length > 0 ? 'especifico' : official.length > 0 ? 'oficial' : 'provisorio'
  const provisionalCriteria = criteriaSource === 'provisorio'
  const subtopics: EvidenceTarget[] = resolved.topic.subtopics.map(({ id, title }) => ({
    id, kind: 'subtopico', text: title, provisional: provisionalCriteria, supersedes: [],
  }))
  const criteria: EvidenceTarget[] = criteriaSource === 'especifico'
    ? custom.map(({ id, text, supersedes }) => ({ id, kind: 'criterio', text, provisional: false, supersedes: [...(supersedes ?? [])] }))
    : official.map((text, index) => ({ id: `${topicId}#c${index + 1}`, kind: 'criterio', text, provisional: false, supersedes: [] }))
  return { subtopics, criteria, provisionalCriteria, criteriaSource }
}

/** Confere a tabela de perfis contra o catálogo atual. */
export function validateTopicEvidenceProfiles(
  profiles: Readonly<Record<string, TopicEvidenceProfile>> = topicEvidenceProfiles,
): void {
  for (const [topicId, profile] of Object.entries(profiles)) {
    if (!findStudyTopic(topicId)) throw new Error(`Perfil de evidência para tópico inexistente: ${topicId}.`)
    for (const key of ['natureza', 'integracao', 'transferencia'] as const) {
      if (![1, 2, 3].includes(profile.scores?.[key])) throw new Error(`Perfil ${topicId}: nota de ${key} deve ser 1, 2 ou 3.`)
    }
    if (typeof profile.rationale !== 'string' || profile.rationale.trim().length < 10) throw new Error(`Perfil ${topicId}: justificativa obrigatória.`)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(profile.classifiedAt ?? '')) throw new Error(`Perfil ${topicId}: classifiedAt deve ser AAAA-MM-DD.`)
    const ids = new Set<string>()
    for (const criterion of profile.criteria ?? []) {
      if (!criterion.id.startsWith(`${topicId}#`)) throw new Error(`Perfil ${topicId}: critério ${criterion.id} deve começar com "${topicId}#".`)
      if (ids.has(criterion.id)) throw new Error(`Perfil ${topicId}: critério duplicado ${criterion.id}.`)
      if (!criterion.text?.trim()) throw new Error(`Perfil ${topicId}: critério ${criterion.id} sem texto.`)
      ids.add(criterion.id)
    }
  }
}

export type TargetState = 'sem_evidencia' | 'em_pratica' | 'demonstrado' | 'falha_pendente'

export interface TargetEvaluation extends EvidenceTarget {
  state: TargetState
  successes: string[]
  failures: string[]
  practices: string[]
  creditedSuccesses: number
  creditedIndependent: number
}

export interface ChecklistItem {
  id: 'subtopicos' | 'criterios' | 'sucessos' | 'independentes' | 'explicacao' | 'aplicacao' | 'dias' | 'revisao' | 'prerequisitos'
  label: string
  met: boolean
  detail: string
}

export type EvidenceVerdict = 'suficiente' | 'insuficiente' | 'ja_concluido'

export interface TopicEvaluation {
  topicId: string
  evaluatorVersion: string
  criteriaSetId: string
  level: EvidenceLevel
  provisionalLevel: boolean
  levelRationale: string
  provisionalCriteria: boolean
  criteriaSource: TopicEvidenceTargets['criteriaSource']
  verdict: EvidenceVerdict
  eligibleForConfirmation: boolean
  checklist: ChecklistItem[]
  targets: TargetEvaluation[]
  counts: { successes: number; creditedSuccesses: number; independent: number; creditedIndependent: number; explanations: number; applications: number; integratedApplications: number; distinctDays: number }
  evidenceDays: string[]
  evidenceIds: string[]
  /** Evidências ligadas a IDs que não existem mais no tópico (preservadas, não contadas). */
  unmatchedEvidence: string[]
  geminiSuggestion: 'manter' | 'Em andamento' | 'Concluído' | null
  warnings: string[]
}

type Outcome = 'sucesso' | 'pratica' | 'falha'

interface EvidenceEvent {
  id: string
  date: string
  order: number
  type: 'exercicio' | 'explicacao' | 'aplicacao'
  outcome: Outcome | null
  independent: boolean
  integrated: boolean
  review: boolean
  targets: string[]
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as Record<string, unknown>).sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify((value as Record<string, unknown>)[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

/** Hash não criptográfico (cyrb53) usado só para identificar conjuntos de critérios. */
function cyrb53(text: string): string {
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    h1 = Math.imul(h1 ^ code, 2654435761)
    h2 = Math.imul(h2 ^ code, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(14, '0')
}

function dayNumber(date: string): number {
  const [year, month, day] = date.split('-').map(Number)
  return Math.floor(Date.UTC(year, month - 1, day) / 86_400_000)
}

/** Ordena relatórios de forma determinística: início da sessão, depois report_id. */
export function sortReports(reports: readonly StudyReport[]): StudyReport[] {
  return [...reports].sort((left, right) => {
    const leftSession = left.session?.started_at
    const rightSession = right.session?.started_at
    if (leftSession !== undefined && rightSession !== undefined) {
      return Date.parse(leftSession) - Date.parse(rightSession)
    }
    if (leftSession !== undefined) return -1
    if (rightSession !== undefined) return 1
    return left.report_id.localeCompare(right.report_id)
  })
}

function collectEvents(topicId: string, reports: readonly StudyReport[], aliases: ReadonlyMap<string, string>): { events: EvidenceEvent[]; unmatched: string[] } {
  const events: EvidenceEvent[] = []
  const unmatched = new Set<string>()
  const seen = new Set<string>()
  let order = 0
  const mapTargets = (eventId: string, ids: readonly string[]) => {
    const mapped = new Set<string>()
    for (const id of ids) {
      const target = aliases.get(id)
      if (target) mapped.add(target)
      else unmatched.add(`${eventId} → ${id}`)
    }
    return [...mapped].sort()
  }
  for (const report of sortReports(reports)) {
    // Data local da sessão, no fuso declarado no próprio relatório.
    // Aceita relatórios sem session (dados simplificados de importação).
    const date = report.session?.started_at?.slice(0, 10) || '0001-01-01'
    for (const study of report.studies) {
      if (study.topic_id !== topicId) continue
      const reviewedSubtopics = new Set(study.subtopics
        .filter(({ coverage }) => coverage === 'revisado')
        .map(({ id }) => id))
      for (const exercise of study.exercises) {
        if (!exercise.attempted) continue
        const id = `${report.report_id}:${exercise.id}`
        if (seen.has(id)) continue
        seen.add(id)
        const success = exercise.result === 'acertou' && successHelpLevels.has(exercise.help_level ?? '')
        const outcome: Outcome = success ? 'sucesso' : exercise.result === 'errou' ? 'falha' : 'pratica'
        events.push({
          id, date, order: order++, type: 'exercicio', outcome,
          independent: success && exercise.help_level === 'Independente',
          integrated: exercise.kind === 'tarefa_integrada',
          review: exercise.subtopics.some((id) => reviewedSubtopics.has(id)),
          targets: mapTargets(id, [...exercise.subtopics, ...exercise.criteria]),
        })
      }
      study.demonstrations.forEach((demonstration, index) => {
        const id = `${report.report_id}:${topicId}:demo${index + 1}`
        events.push({
          id, date, order: order++, type: demonstration.type, outcome: null,
          independent: false, integrated: demonstration.integrated, review: false,
          targets: mapTargets(id, [...demonstration.subtopics, ...demonstration.criteria]),
        })
      })
    }
  }
  return { events, unmatched: [...unmatched].sort() }
}

function stateOf(successIndex: number, failureIndex: number, practiced: boolean): TargetState {
  if (failureIndex > successIndex) return 'falha_pendente'
  if (successIndex >= 0) return 'demonstrado'
  return practiced ? 'em_pratica' : 'sem_evidencia'
}

const stateLabels: Record<TargetState, string> = {
  sem_evidencia: 'sem evidência',
  em_pratica: 'só prática',
  demonstrado: 'demonstrado',
  falha_pendente: 'falha pendente de recuperação',
}

export interface EvaluateTopicInput {
  topicId: string
  /** Todos os relatórios v3 já validados (histórico + relatório em prévia). */
  reports: readonly StudyReport[]
  currentStatus: TopicStatus
  /** Status atual de outros tópicos (para pré-requisitos). */
  statusOf: (topicId: string) => TopicStatus
  profiles?: Readonly<Record<string, TopicEvidenceProfile>>
}

export function evaluateTopicEvidence(input: EvaluateTopicInput): TopicEvaluation {
  const { topicId, reports, currentStatus, statusOf } = input
  const profiles = input.profiles ?? topicEvidenceProfiles
  // Verificar se é um tópico livre
  if (isFreeTopicId(topicId)) {
    // Tópicos livres requerem registro prévio para confirmação
    // Verificar se há um registro de tópico livre existente nos reports (study topic_id)
    const hasFreeTopicRecord = reports.some((report) =>
      report.studies.some((study) => study.topic_id === topicId)
    )
    // Tópicos livres só podem ser confirmados se tiverem registro prévio
    // (importação de relatório ou registro explícito)
    return {
      topicId,
      evaluatorVersion: '',
      criteriaSetId: '',
      level: 1,
      provisionalLevel: false,
      levelRationale: '', // Tópicos livres não têm nível rationale
      provisionalCriteria: true, // Tópicos livres usam critérios provisórios (subtópicos)
      criteriaSource: 'provisorio',
      verdict: 'suficiente',
      eligibleForConfirmation: hasFreeTopicRecord, // Concede elegibilidade apenas se houver registro prévio
      checklist: [], // Lista vazia - sem requisitos para tópicos livres
      targets: [], // Tópicos livres não têm targets definidos no mesmo modelo
      counts: {
        successes: 0,
        creditedSuccesses: 0,
        independent: 0,
        creditedIndependent: 0,
        explanations: 0,
        applications: 0,
        integratedApplications: 0,
        distinctDays: 0,
      },
      evidenceDays: [],
      evidenceIds: [],
      unmatchedEvidence: [],
      geminiSuggestion: null,
      warnings: [],
    }
  }
  const resolved = findStudyTopic(topicId)
  if (!resolved) throw new Error(`O tópico ${topicId} não existe no catálogo atual.`)
  const profile = getTopicEvidenceProfile(topicId, profiles)
  const { minimums } = profile
  const targetsInfo = getTopicEvidenceTargets(topicId, profiles)
  const allTargets = [...targetsInfo.subtopics, ...targetsInfo.criteria]

  const aliases = new Map<string, string>()
  for (const target of allTargets) {
    aliases.set(target.id, target.id)
    for (const previous of target.supersedes) if (!aliases.has(previous)) aliases.set(previous, target.id)
  }

  const { events, unmatched } = collectEvents(topicId, reports, aliases)

  // Estado de cada requisito, em ordem cronológica.
  const evaluations = new Map<string, TargetEvaluation & { lastSuccess: number; lastFailure: number }>()
  for (const target of allTargets) {
    evaluations.set(target.id, { ...target, state: 'sem_evidencia', successes: [], failures: [], practices: [], creditedSuccesses: 0, creditedIndependent: 0, lastSuccess: -1, lastFailure: -1 })
  }
  for (const event of events) {
    if (event.type !== 'exercicio') continue
    for (const targetId of event.targets) {
      const target = evaluations.get(targetId)!
      if (event.outcome === 'sucesso') { target.successes.push(event.id); target.lastSuccess = event.order }
      else if (event.outcome === 'falha') { target.failures.push(event.id); target.lastFailure = event.order }
      else target.practices.push(event.id)
    }
  }
  for (const target of evaluations.values()) {
    target.state = stateOf(target.lastSuccess, target.lastFailure, target.practices.length > 0)
  }

  // Crédito distribuído: cada sucesso conta uma vez, para um único subtópico, até o limite por subtópico.
  const subtopicIds = targetsInfo.subtopics.map(({ id }) => id)
  const subtopicOrder = new Map(subtopicIds.map((id, index) => [id, index]))
  const successCap = Math.ceil(minimums.successes / subtopicIds.length)
  const independentCap = Math.ceil(minimums.independent / subtopicIds.length)
  const successEvents = events.filter((event) => event.type === 'exercicio' && event.outcome === 'sucesso')
  const assign = (field: 'creditedSuccesses' | 'creditedIndependent', cap: number, candidates: readonly EvidenceEvent[]) => {
    let credited = 0
    for (const event of candidates) {
      const options = event.targets
        .filter((id) => subtopicOrder.has(id))
        .map((id) => evaluations.get(id)!)
        .filter((target) => target[field] < cap)
        .sort((left, right) => left[field] - right[field] || subtopicOrder.get(left.id)! - subtopicOrder.get(right.id)!)
      if (options.length === 0) continue
      options[0][field] += 1
      credited += 1
    }
    return credited
  }
  const creditedSuccesses = assign('creditedSuccesses', successCap, successEvents)
  const creditedIndependent = assign('creditedIndependent', independentCap, successEvents.filter(({ independent }) => independent))

  const validDemo = (event: EvidenceEvent) => event.targets.length > 0
  const explanations = events.filter((event) => event.type === 'explicacao' && validDemo(event)).length
  const applicationEvents = events.filter((event) =>
    (event.type === 'aplicacao' && validDemo(event)) || (event.type === 'exercicio' && event.integrated && event.outcome === 'sucesso'))
  const integratedApplications = applicationEvents.filter(({ integrated }) => integrated).length
  const evidenceDays = [...new Set(events.filter(({ targets }) => targets.length > 0).map(({ date }) => date))].sort()

  const targets = [...evaluations.values()].map(({ lastSuccess: _s, lastFailure: _f, ...rest }) => rest)
  const pendingOf = (kind: EvidenceTarget['kind']) => targets.filter((target) => target.kind === kind && target.state !== 'demonstrado')
  const describe = (list: readonly TargetEvaluation[]) => list.map(({ id, text, state }) => `${id} (${text}): ${stateLabels[state]}`).join('; ')

  const checklist: ChecklistItem[] = []
  const pendingSubtopics = pendingOf('subtopico')
  checklist.push({
    id: 'subtopicos',
    label: targetsInfo.provisionalCriteria ? 'Cada subtópico (critério provisório) demonstrado' : 'Cada subtópico demonstrado',
    met: pendingSubtopics.length === 0,
    detail: pendingSubtopics.length === 0 ? 'Todos os subtópicos têm sucesso válido.' : `Pendentes: ${describe(pendingSubtopics)}.`,
  })
  if (targetsInfo.criteria.length > 0) {
    const pendingCriteria = pendingOf('criterio')
    checklist.push({
      id: 'criterios', label: 'Cada critério de conclusão demonstrado', met: pendingCriteria.length === 0,
      detail: pendingCriteria.length === 0 ? 'Todos os critérios têm sucesso válido.' : `Pendentes: ${describe(pendingCriteria)}.`,
    })
  }
  checklist.push({
    id: 'sucessos', label: `${minimums.successes} sucessos distribuídos (até ${successCap} por subtópico)`,
    met: creditedSuccesses >= minimums.successes,
    detail: `${creditedSuccesses} creditado(s) de ${successEvents.length} sucesso(s) registrado(s).`,
  })
  checklist.push({
    id: 'independentes', label: `${minimums.independent} sucesso(s) independente(s) distribuído(s) (até ${independentCap} por subtópico)`,
    met: creditedIndependent >= minimums.independent,
    detail: `${creditedIndependent} creditado(s).`,
  })
  checklist.push({
    id: 'explicacao', label: `${minimums.explanations} demonstração de explicação`,
    met: explanations >= minimums.explanations, detail: `${explanations} registrada(s).`,
  })
  if (minimums.application) {
    const met = minimums.integratedApplication ? integratedApplications > 0 : applicationEvents.length > 0
    checklist.push({
      id: 'aplicacao', label: minimums.integratedApplication ? 'Aplicação em tarefa integrada' : 'Demonstração de aplicação',
      met, detail: `${applicationEvents.length} aplicação(ões), ${integratedApplications} integrada(s).`,
    })
  }
  checklist.push({
    id: 'dias', label: `Evidências em ${minimums.distinctDays} dia(s) diferente(s)`,
    met: evidenceDays.length >= minimums.distinctDays,
    detail: evidenceDays.length ? `Dias: ${evidenceDays.join(', ')}.` : 'Nenhum dia com evidência.',
  })
  if (minimums.spacedReviewDays !== null) {
    const firstDay = evidenceDays.length ? dayNumber(evidenceDays[0]) : Number.POSITIVE_INFINITY
    const reviewSuccess = successEvents.find((event) => event.review && dayNumber(event.date) - firstDay >= minimums.spacedReviewDays!)
    checklist.push({
      id: 'revisao', label: `Revisão com sucesso ${minimums.spacedReviewDays} dias ou mais após o primeiro dia`,
      met: !!reviewSuccess,
      detail: reviewSuccess ? `Revisão em ${reviewSuccess.date}.` : 'Nenhuma sessão marcada como revisão com sucesso após o intervalo.',
    })
  }
  const prerequisites = resolved.topic.prerequisites ?? []
  const pendingPrerequisites = prerequisites.filter((id) => statusOf(id) !== 'Concluído')
  checklist.push({
    id: 'prerequisitos', label: 'Pré-requisitos concluídos', met: pendingPrerequisites.length === 0,
    detail: pendingPrerequisites.length === 0 ? (prerequisites.length ? 'Todos concluídos.' : 'Sem pré-requisitos.') : `Pendentes: ${pendingPrerequisites.join(', ')}.`,
  })

  const allMet = checklist.every(({ met }) => met)
  const verdict: EvidenceVerdict = currentStatus === 'Concluído' ? 'ja_concluido' : allMet ? 'suficiente' : 'insuficiente'

  let geminiSuggestion: TopicEvaluation['geminiSuggestion'] = null
  for (const report of sortReports(reports)) {
    for (const study of report.studies) if (study.topic_id === topicId) geminiSuggestion = study.suggested_status
  }

  const warnings: string[] = []
  if (profile.provisionalLevel) warnings.push(`Nível provisório: tópico não classificado; usando nível ${profile.level}.`)
  if (targetsInfo.provisionalCriteria) warnings.push('Critérios provisórios: os subtópicos são usados como critérios até a definição de critérios específicos.')
  if (geminiSuggestion === 'Concluído' && verdict === 'insuficiente') warnings.push('O Gemini sugeriu conclusão, mas as evidências ainda não são suficientes.')
  if (verdict === 'ja_concluido' && targets.some(({ state }) => state === 'falha_pendente')) {
    warnings.push('Tópico já concluído com falha recente: revisão recomendada (o status não é rebaixado).')
  }
  if (unmatched.length) warnings.push(`${unmatched.length} evidência(s) ligada(s) a critérios ou subtópicos que não existem mais; preservadas e não contadas.`)

  return {
    topicId,
    evaluatorVersion,
    criteriaSetId: cyrb53(stableStringify(allTargets.map(({ id, kind, text, supersedes }) => ({ id, kind, text, supersedes })))),
    level: profile.level,
    provisionalLevel: profile.provisionalLevel,
    levelRationale: profile.rationale,
    provisionalCriteria: targetsInfo.provisionalCriteria,
    criteriaSource: targetsInfo.criteriaSource,
    verdict,
    eligibleForConfirmation: verdict === 'suficiente',
    checklist,
    targets,
    counts: {
      successes: successEvents.length,
      creditedSuccesses,
      independent: successEvents.filter(({ independent }) => independent).length,
      creditedIndependent,
      explanations,
      applications: applicationEvents.length,
      integratedApplications,
      distinctDays: evidenceDays.length,
    },
    evidenceDays,
    evidenceIds: events.map(({ id }) => id).sort(),
    unmatchedEvidence: unmatched,
    geminiSuggestion,
    warnings,
  }
}

export interface StatusChangePlan {
  /** Novo status a gravar, ou null quando o status não muda. */
  status: TopicStatus | null
  reason: string
}

/**
 * Decide o efeito de um relatório no status do tópico. Nunca rebaixa um tópico
 * concluído e só conclui com veredito suficiente E confirmação explícita da usuária.
 */
export function planTopicStatusChange(input: {
  currentStatus: TopicStatus
  evaluation: TopicEvaluation
  suggestedStatus: 'manter' | 'Em andamento' | 'Concluído'
  userConfirmedCompletion: boolean
}): StatusChangePlan {
  const { currentStatus, evaluation, suggestedStatus, userConfirmedCompletion } = input
  if (currentStatus === 'Concluído') {
    if (userConfirmedCompletion) throw new Error('O tópico já está concluído; não há conclusão a confirmar.')
    return { status: null, reason: 'Tópico já concluído; importações nunca rebaixam o status.' }
  }
  if (userConfirmedCompletion) {
    if (!evaluation.eligibleForConfirmation) throw new Error('A conclusão só pode ser confirmada com veredito suficiente do Dashboard.')
    return { status: 'Concluído', reason: 'Evidências suficientes e conclusão confirmada pela usuária.' }
  }
  if (suggestedStatus === 'manter') return { status: null, reason: 'Relatório pede para manter o status.' }
  if (currentStatus === 'Em andamento') return { status: null, reason: 'Tópico já em andamento; conclusão exige confirmação.' }
  return { status: 'Em andamento', reason: 'Tópico estudado neste relatório; conclusão não confirmada.' }
}
