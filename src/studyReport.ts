/*
 * Contrato v3: relatório diário de estudo (ex.: gerado pelo Gemini).
 *
 * Somente validação e impressão digital; nenhuma gravação. O relatório registra
 * evidências e uma sugestão de status. O veredito sobre conclusão é calculado pelo
 * avaliador do Dashboard (learningEvidence.ts) e exige confirmação da usuária.
 */
import { findStudyTopic } from './studyCatalog'
import { getTopicEvidenceTargets } from './learningEvidence'
import { isFreeTopicId, normalizeFreeTopicId } from './studyData'

export const reportHelpLevels = ['Independente', 'Dica leve', 'Orientação guiada', 'Apoio completo'] as const
export type ReportHelpLevel = (typeof reportHelpLevels)[number]
export const exerciseResults = ['acertou', 'parcial', 'errou', 'nao_tentado'] as const
export type ExerciseResult = (typeof exerciseResults)[number]
export const exerciseKinds = ['exercicio', 'tarefa_integrada'] as const
export const subtopicCoverageValues = ['explicado', 'praticado', 'revisado'] as const
export type SubtopicCoverage = (typeof subtopicCoverageValues)[number]
export const demonstrationTypes = ['explicacao', 'aplicacao'] as const
export const suggestedStatuses = ['manter', 'Em andamento', 'Concluído'] as const
export type SuggestedStatus = (typeof suggestedStatuses)[number]

export const studyReportLimits = {
  maxBytes: 64 * 1024,
  maxStudies: 20,
  maxExercises: 30,
  maxDemonstrations: 20,
  maxListItems: 30,
  maxItemLength: 500,
  maxTextLength: 1000,
  minDemonstrationLength: 40,
  maxSourceLength: 100,
  maxDurationMinutes: 720,
  maxExerciseSubtopics: 2,
  futureToleranceMs: 5 * 60_000,
} as const

export interface ReportExercise {
  id: string
  description: string
  attempted: boolean
  result: ExerciseResult
  help_level: ReportHelpLevel | null
  kind: (typeof exerciseKinds)[number]
  subtopics: string[]
  criteria: string[]
  notes: string | null
}

export interface ReportDemonstration {
  type: (typeof demonstrationTypes)[number]
  description: string
  subtopics: string[]
  criteria: string[]
  integrated: boolean
}

export interface ReportStudy {
  subject_id: string
  topic_id: string
  subtopics: { id: string; title: string; coverage: SubtopicCoverage }[]
  content_studied: string[]
  consolidated: string[]
  difficulties: string[]
  exercises: ReportExercise[]
  demonstrations: ReportDemonstration[]
  suggested_status: SuggestedStatus
  justification: string
}

export interface StudyReport {
  schema_version: 3
  report_id: string
  source: string
  session?: { started_at: string; ended_at: string; duration_minutes: number }
  studies: ReportStudy[]
  next_step: { topic_id: string; description: string } | null
  notes: string[]
}

export interface StudyReportValidationOptions {
  /** Referência de "agora" para recusar datas futuras (padrão: relógio atual). */
  now?: Date
  /**
   * Modo histórico: valida apenas a estrutura de relatórios já importados, sem conferir
   * o catálogo atual nem datas futuras. Usado para reavaliar evidências depois que o
   * catálogo ou os critérios mudarem, sem descartar o histórico.
   */
allowFreeStudies?: boolean
  historical?: boolean
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function onlyKeys(value: Record<string, unknown>, keys: readonly string[], label: string, optional: readonly string[] = []): void {
  const extra = Object.keys(value).filter((key) => !keys.includes(key))
  if (extra.length) throw new Error(`${label} contém campo(s) desconhecido(s): ${extra.join(', ')}.`)
  const missing = keys.filter((key) => !(key in value) && !optional.includes(key))
  if (missing.length) throw new Error(`${label} não tem o(s) campo(s) obrigatório(s): ${missing.join(', ')}.`)
}

function text(value: unknown, label: string, max: number = studyReportLimits.maxTextLength, min = 1): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label} deve ser um texto não vazio.`)
  const trimmed = value.trim()
  if (trimmed.length < min) throw new Error(`${label} deve ter pelo menos ${min} caracteres.`)
  if (trimmed.length > max) throw new Error(`${label} excede ${max} caracteres.`)
  return trimmed
}

function textList(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) throw new Error(`${label} deve ser uma lista.`)
  if (value.length > studyReportLimits.maxListItems) throw new Error(`${label} excede ${studyReportLimits.maxListItems} itens.`)
  return value.map((item, index) => text(item, `${label}[${index}]`, studyReportLimits.maxItemLength))
}

function idList(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) throw new Error(`${label} deve ser uma lista.`)
  const ids = value.map((item, index) => text(item, `${label}[${index}]`, 200))
  if (new Set(ids).size !== ids.length) throw new Error(`${label} contém IDs repetidos.`)
  return ids
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], label: string): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) throw new Error(`${label} deve ser um destes valores: ${allowed.join(', ')}.`)
  return value as T
}

function validateDateTime(value: unknown, label: string): string {
  const date = text(value, label, 40)
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|([+-])(\d{2}):(\d{2}))$/.exec(date)
  if (!match) throw new Error(`${label} deve ser uma data ISO 8601 válida com fuso horário explícito.`)
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, zone, , zoneHourText, zoneMinuteText] = match
  const year = Number(yearText)
  const month = Number(monthText)
  const day = Number(dayText)
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const monthDays = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  if (
    month < 1 || month > 12 || day < 1 || day > monthDays[month - 1]
    || Number(hourText) > 23 || Number(minuteText) > 59 || Number(secondText) > 59
    || (zone !== 'Z' && (Number(zoneHourText) > 23 || Number(zoneMinuteText) > 59))
    || Number.isNaN(Date.parse(date))
  ) throw new Error(`${label} deve ser uma data ISO 8601 válida com fuso horário explícito.`)
  return date
}

function normalizeTitle(value: string): string {
  return value.normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('pt-BR')
}

export function validateStudyReport(input: unknown, options: StudyReportValidationOptions = {}): StudyReport {
  const strict = !options.historical
  if (!isObject(input)) throw new Error('O relatório deve ser um objeto JSON.')
  onlyKeys(input, ['schema_version', 'report_id', 'source', 'session', 'studies', 'next_step', 'notes'], 'O relatório', ['session'])
  if (input.schema_version !== 3) throw new Error('Versão de relatório não suportada; esperado schema_version 3.')
  const reportId = text(input.report_id, 'report_id', 36)
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(reportId)) throw new Error('report_id deve ser um UUID válido.')
  const source = text(input.source, 'source', studyReportLimits.maxSourceLength)

  let startedAt: string | undefined
  let endedAt: string | undefined
  let duration: number | undefined

  if (input.session !== undefined) {
    if (!isObject(input.session)) throw new Error('session deve ser um objeto.')
    onlyKeys(input.session, ['started_at', 'ended_at', 'duration_minutes'], 'session')
    startedAt = validateDateTime(input.session.started_at, 'session.started_at')
    endedAt = validateDateTime(input.session.ended_at, 'session.ended_at')
    const elapsedMs = Date.parse(endedAt) - Date.parse(startedAt)
    if (elapsedMs <= 0) throw new Error('session.ended_at deve ser posterior a session.started_at.')
    if (elapsedMs > 24 * 3_600_000) throw new Error('A sessão não pode durar mais de 24 horas entre início e fim.')
    duration = input.session.duration_minutes as number
    if (typeof duration !== 'number' || !Number.isInteger(duration) || duration < 1 || duration > studyReportLimits.maxDurationMinutes) {
      throw new Error(`session.duration_minutes deve ser um inteiro entre 1 e ${studyReportLimits.maxDurationMinutes}.`)
    }
    if (duration > Math.ceil(elapsedMs / 60_000)) throw new Error('session.duration_minutes não pode exceder o intervalo entre início e fim.')
    if (strict) {
      const now = (options.now ?? new Date()).getTime()
      if (Date.parse(endedAt) > now + studyReportLimits.futureToleranceMs) throw new Error('A sessão não pode terminar no futuro.')
    }
  }

  if (!Array.isArray(input.studies) || input.studies.length === 0) throw new Error('studies deve ser uma lista com pelo menos um tópico.')
  if (input.studies.length > studyReportLimits.maxStudies) throw new Error(`studies excede ${studyReportLimits.maxStudies} tópicos.`)
  const exerciseIds = new Set<string>()
  const studies = input.studies.map((value, index): ReportStudy => {
    const label = `studies[${index}]`
    if (!isObject(value)) throw new Error(`${label} deve ser um objeto.`)
    // Aliases emitted by some Gemini prompts, normalized to the canonical v3
    // contract. Unknown fields beyond these aliases are still rejected below.
    const study = { ...value }
    if ('proposed_status' in study) {
      if (!('suggested_status' in study)) study.suggested_status = study.proposed_status
      delete study.proposed_status
    }
    const aliasNotes: string[] = []
    if ('mastery_evidence' in study) {
      const evidence = study.mastery_evidence
      const items = Array.isArray(evidence) ? evidence : [evidence]
      for (const item of items) {
        if (typeof item === 'string' && item.trim()) aliasNotes.push(`Evidência de domínio: ${item.trim()}`)
        else if (isObject(item) && typeof item.description === 'string') aliasNotes.push(`Evidência de domínio: ${item.description}`)
        else throw new Error(`${label}.mastery_evidence deve ser texto ou lista de textos/descrições.`)
      }
      delete study.mastery_evidence
    }
    if ('completion_criteria_met' in study) {
      const criteria = study.completion_criteria_met
      if (typeof criteria === 'boolean') aliasNotes.push(`Critérios de conclusão atendidos (relato): ${criteria ? 'sim' : 'não'}.`)
      else if (Array.isArray(criteria) && criteria.every((c) => typeof c === 'string')) aliasNotes.push(`Critérios de conclusão atendidos (relato): ${criteria.join('; ')}.`)
      else throw new Error(`${label}.completion_criteria_met deve ser booleano ou lista de textos.`)
      delete study.completion_criteria_met
    }
    if (aliasNotes.length) {
      const base = typeof study.justification === 'string' ? study.justification : ''
      study.justification = [base, ...aliasNotes].filter(Boolean).join(' ')
    }
    const value2 = study
    onlyKeys(value2, ['subject_id', 'topic_id', 'subtopics', 'content_studied', 'consolidated', 'difficulties', 'exercises', 'demonstrations', 'suggested_status', 'justification'], label, ['demonstrations'])
    const subjectId = text(value2.subject_id, `${label}.subject_id`, 200)
    const topicId = text(value2.topic_id, `${label}.topic_id`, 200)
    const catalogEntry = findStudyTopic(topicId)
    let resolvedTopic = catalogEntry?.topic

    if (!resolvedTopic) {
      if (strict && !options.allowFreeStudies) {
        throw new Error(`${label}.topic_id “${topicId}” não existe no catálogo atual.`)
      }

      if (options.allowFreeStudies) {
        resolvedTopic = {
          id: normalizeFreeTopicId(topicId),
          title: topicId,
          subtopics: [],
        }
      }
    }

    // Determinar o topic_id a retornar no relatório:
    // - Se o tópico resolvido for livre (ID começa com "livre-"), usar o ID normalizado
    // - Caso contrário, manter o topic_id original
    const reportTopicId = isFreeTopicId(resolvedTopic?.id ?? '') ? resolvedTopic!.id : topicId

    if (catalogEntry && catalogEntry.subject.id !== subjectId) {
      throw new Error(`${label}.subject_id não corresponde ao tópico informado.`)
    }

    const isFreeTopic = resolvedTopic
      ? isFreeTopicId(resolvedTopic.id)
      : false

    const catalogSubtopics = new Map<string, string>(
      resolvedTopic && !isFreeTopic
        ? resolvedTopic.subtopics.map(({ id, title }): [string, string] => [id, title])
        : []
    )

    const officialCriteria = new Set(
      strict && resolvedTopic && !isFreeTopic
        ? getTopicEvidenceTargets(topicId).criteria.map(({ id }) => id)
        : []
    )

    if (!Array.isArray(value2.subtopics) || value2.subtopics.length === 0) throw new Error(`${label}.subtopics deve listar pelo menos um subtópico estudado.`)
    const subtopics = value2.subtopics.map((item, subIndex) => {
      const subLabel = `${label}.subtopics[${subIndex}]`
      if (!isObject(item)) throw new Error(`${subLabel} deve ser um objeto.`)
      onlyKeys(item, ['id', 'title', 'coverage'], subLabel)
      const id = text(item.id, `${subLabel}.id`, 200)
      const title = text(item.title, `${subLabel}.title`, 200)
      if (strict && !isFreeTopic) {
        const catalogTitle = catalogSubtopics.get(id)
        if (catalogTitle === undefined) throw new Error(`${subLabel}.id “${id}” não pertence ao tópico ${topicId}.`)
        if (normalizeTitle(catalogTitle) !== normalizeTitle(title)) {
          throw new Error(`${subLabel}.title “${title}” não corresponde ao subtópico ${id} (“${catalogTitle}”) do catálogo atual.`)
        }
      }
      return { id, title, coverage: oneOf(item.coverage, subtopicCoverageValues, `${subLabel}.coverage`) }
    })
    const coveredIds = new Set(subtopics.map(({ id }) => id))
    if (coveredIds.size !== subtopics.length) throw new Error(`${label}.subtopics contém subtópicos repetidos.`)

    const checkTargets = (subtopicIds: string[], criteria: string[], itemLabel: string) => {
      if (!strict || isFreeTopic) return
      for (const id of subtopicIds) {
        if (!catalogSubtopics.has(id)) throw new Error(`${itemLabel}.subtopics: “${id}” não pertence ao tópico ${topicId}.`)
        if (!coveredIds.has(id)) throw new Error(`${itemLabel}.subtopics: “${id}” precisa constar em ${label}.subtopics.`)
      }
      for (const id of criteria) {
        if (!officialCriteria.has(id)) throw new Error(`${itemLabel}.criteria: “${id}” não é um critério de conclusão do tópico ${topicId}.`)
      }
    }

    if (!Array.isArray(value2.exercises)) throw new Error(`${label}.exercises deve ser uma lista.`)
    if (value2.exercises.length > studyReportLimits.maxExercises) throw new Error(`${label}.exercises excede ${studyReportLimits.maxExercises} itens.`)
    const exercises = value2.exercises.map((item, exIndex): ReportExercise => {
      const exLabel = `${label}.exercises[${exIndex}]`
      if (!isObject(item)) throw new Error(`${exLabel} deve ser um objeto.`)
      onlyKeys(item, ['id', 'description', 'attempted', 'result', 'help_level', 'kind', 'subtopics', 'criteria', 'notes'], exLabel)
      const id = text(item.id, `${exLabel}.id`, 40)
      if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error(`${exLabel}.id deve conter apenas letras, números, "_" ou "-".`)
      if (exerciseIds.has(id)) throw new Error(`${exLabel}.id “${id}” repete o ID de outro exercício do relatório.`)
      exerciseIds.add(id)
      if (typeof item.attempted !== 'boolean') throw new Error(`${exLabel}.attempted deve ser booleano.`)
      const result = oneOf(item.result, exerciseResults, `${exLabel}.result`)
      if (!item.attempted && result !== 'nao_tentado') throw new Error(`${exLabel}: exercício não tentado deve ter result "nao_tentado".`)
      if (item.attempted && result === 'nao_tentado') throw new Error(`${exLabel}: exercício tentado precisa de um resultado.`)
      let helpLevel: ReportHelpLevel | null = null
      if (item.attempted) helpLevel = oneOf(item.help_level, reportHelpLevels, `${exLabel}.help_level`)
      else if (item.help_level !== null) throw new Error(`${exLabel}.help_level deve ser null quando o exercício não foi tentado.`)
      const kind = oneOf(item.kind, exerciseKinds, `${exLabel}.kind`)
      const subtopicIds = idList(item.subtopics, `${exLabel}.subtopics`)
      if (subtopicIds.length === 0) throw new Error(`${exLabel}.subtopics deve indicar pelo menos um subtópico.`)
      if (kind === 'exercicio' && subtopicIds.length > studyReportLimits.maxExerciseSubtopics) {
        throw new Error(`${exLabel}: um exercício comum pode cobrir no máximo ${studyReportLimits.maxExerciseSubtopics} subtópicos; use kind "tarefa_integrada".`)
      }
      if (kind === 'tarefa_integrada' && strict && subtopicIds.length < Math.min(2, catalogSubtopics.size)) {
        throw new Error(`${exLabel}: uma tarefa integrada deve cobrir pelo menos 2 subtópicos.`)
      }
      const criteria = idList(item.criteria, `${exLabel}.criteria`)
      checkTargets(subtopicIds, criteria, exLabel)
      let notes: string | null = null
      if (item.notes !== null) notes = text(item.notes, `${exLabel}.notes`, studyReportLimits.maxItemLength)
      return {
        id, description: text(item.description, `${exLabel}.description`), attempted: item.attempted, result,
        help_level: helpLevel, kind, subtopics: subtopicIds, criteria, notes,
      }
    })

    if (value2.demonstrations !== undefined && !Array.isArray(value2.demonstrations)) throw new Error(`${label}.demonstrations deve ser uma lista.`)
    if ((value2.demonstrations?.length ?? 0) > studyReportLimits.maxDemonstrations) throw new Error(`${label}.demonstrations excede ${studyReportLimits.maxDemonstrations} itens.`)
    const demonstrations = (value2.demonstrations ?? []).map((item, demoIndex): ReportDemonstration => {
      const demoLabel = `${label}.demonstrations[${demoIndex}]`
      if (!isObject(item)) throw new Error(`${demoLabel} deve ser um objeto.`)
      onlyKeys(item, ['type', 'description', 'subtopics', 'criteria', 'integrated'], demoLabel)
      const type = oneOf(item.type, demonstrationTypes, `${demoLabel}.type`)
      const description = text(item.description, `${demoLabel}.description`, studyReportLimits.maxTextLength, studyReportLimits.minDemonstrationLength)
      if (typeof item.integrated !== 'boolean') throw new Error(`${demoLabel}.integrated deve ser booleano.`)
      if (item.integrated && type !== 'aplicacao') throw new Error(`${demoLabel}: apenas aplicações podem ser integradas.`)
      const subtopicIds = idList(item.subtopics, `${demoLabel}.subtopics`)
      if (subtopicIds.length === 0) throw new Error(`${demoLabel}.subtopics deve indicar pelo menos um subtópico.`)
      const criteria = idList(item.criteria, `${demoLabel}.criteria`)
      checkTargets(subtopicIds, criteria, demoLabel)
      return { type, description, subtopics: subtopicIds, criteria, integrated: item.integrated }
    })

    return {
      subject_id: subjectId,
      topic_id: reportTopicId,
      subtopics,
      content_studied: textList(value2.content_studied, `${label}.content_studied`),
      consolidated: textList(value2.consolidated, `${label}.consolidated`),
      difficulties: textList(value2.difficulties, `${label}.difficulties`),
      exercises,
      demonstrations,
      suggested_status: oneOf(value2.suggested_status, suggestedStatuses, `${label}.suggested_status`),
      justification: text(value2.justification, `${label}.justification`),
    }
  })
  if (new Set(studies.map(({ topic_id: topicId }) => topicId)).size !== studies.length) throw new Error('studies contém tópicos repetidos.')

  let nextStep: StudyReport['next_step'] = null
  if (input.next_step !== null) {
    if (!isObject(input.next_step)) throw new Error('next_step deve ser um objeto ou null.')
    onlyKeys(input.next_step, ['topic_id', 'description'], 'next_step')
    const topicId = text(input.next_step.topic_id, 'next_step.topic_id', 200)
    if (strict && !findStudyTopic(topicId) && !isFreeTopicId(topicId)) throw new Error(`next_step.topic_id “${topicId}” não existe no catálogo atual.`)
    nextStep = { topic_id: topicId, description: text(input.next_step.description, 'next_step.description') }
  }

  const reportWithoutSession: Omit<StudyReport, 'session'> = {
    schema_version: 3,
    report_id: reportId,
    source,
    studies,
    next_step: nextStep,
    notes: textList(input.notes, 'notes'),
  }

  let sessionData: StudyReport['session'] | undefined

  if (input.session !== undefined) {
    const startedAt = validateDateTime(input.session.started_at, 'session.started_at')
    const endedAt = validateDateTime(input.session.ended_at, 'session.ended_at')
    const elapsedMs = Date.parse(endedAt) - Date.parse(startedAt)
    if (elapsedMs <= 0) throw new Error('session.ended_at deve ser posterior a session.started_at.')
    if (elapsedMs > 24 * 3_600_000) throw new Error('A sessão não pode durar mais de 24 horas entre início e fim.')
    const duration = input.session.duration_minutes
    if (typeof duration !== 'number' || !Number.isInteger(duration) || duration < 1 || duration > studyReportLimits.maxDurationMinutes) {
      throw new Error(`session.duration_minutes deve ser um inteiro entre 1 e ${studyReportLimits.maxDurationMinutes}.`)
    }
    if (duration > Math.ceil(elapsedMs / 60_000)) throw new Error('session.duration_minutes não pode exceder o intervalo entre início e fim.')
    if (strict) {
      const now = (options.now ?? new Date()).getTime()
      if (Date.parse(endedAt) > now + studyReportLimits.futureToleranceMs) throw new Error('A sessão não pode terminar no futuro.')
    }
    sessionData = { started_at: startedAt, ended_at: endedAt, duration_minutes: duration }
  }

  return {
    ...reportWithoutSession,
    ...(sessionData ? { session: sessionData } : {}),
  }
}

export function parseStudyReportJson(input: string, options: StudyReportValidationOptions = {}): StudyReport {
  if (new TextEncoder().encode(input).length > studyReportLimits.maxBytes) {
    throw new Error(`O relatório excede ${studyReportLimits.maxBytes / 1024} KB.`)
  }
  let parsed: unknown
  try { parsed = JSON.parse(input) }
  catch (error) {
    if (error instanceof SyntaxError) throw new Error('O arquivo selecionado não contém um JSON válido.')
    throw error
  }
  return validateStudyReport(parsed, options)
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as Record<string, unknown>).sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify((value as Record<string, unknown>)[key])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

const sha256RoundConstants = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

function rotateRight(value: number, amount: number): number {
  return (value >>> amount) | (value << (32 - amount))
}

function sha256Hex(text: string): string {
  const bytes = new TextEncoder().encode(text)
  const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64
  const message = new Uint8Array(paddedLength)
  message.set(bytes)
  message[bytes.length] = 0x80
  const view = new DataView(message.buffer)
  const bitLength = bytes.length * 8
  view.setUint32(paddedLength - 8, Math.floor(bitLength / 0x1_0000_0000), false)
  view.setUint32(paddedLength - 4, bitLength >>> 0, false)

  const hash = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ])
  const words = new Uint32Array(64)
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let index = 0; index < 16; index += 1) words[index] = view.getUint32(offset + index * 4, false)
    for (let index = 16; index < 64; index += 1) {
      const previous15 = words[index - 15]
      const previous2 = words[index - 2]
      const sigma0 = rotateRight(previous15, 7) ^ rotateRight(previous15, 18) ^ (previous15 >>> 3)
      const sigma1 = rotateRight(previous2, 17) ^ rotateRight(previous2, 19) ^ (previous2 >>> 10)
      words[index] = (words[index - 16] + sigma0 + words[index - 7] + sigma1) >>> 0
    }

    let a = hash[0]
    let b = hash[1]
    let c = hash[2]
    let d = hash[3]
    let e = hash[4]
    let f = hash[5]
    let g = hash[6]
    let h = hash[7]
    for (let index = 0; index < 64; index += 1) {
      const sum1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25)
      const choose = (e & f) ^ (~e & g)
      const temp1 = (h + sum1 + choose + sha256RoundConstants[index] + words[index]) >>> 0
      const sum0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22)
      const majority = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (sum0 + majority) >>> 0
      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }
    hash[0] = (hash[0] + a) >>> 0
    hash[1] = (hash[1] + b) >>> 0
    hash[2] = (hash[2] + c) >>> 0
    hash[3] = (hash[3] + d) >>> 0
    hash[4] = (hash[4] + e) >>> 0
    hash[5] = (hash[5] + f) >>> 0
    hash[6] = (hash[6] + g) >>> 0
    hash[7] = (hash[7] + h) >>> 0
  }
  return [...hash].map((word) => word.toString(16).padStart(8, '0')).join('')
}

/** JSON estável dos campos do relatório, sem report_id; mantém o contrato usado historicamente. */
export function canonicalStudyReportContent(report: StudyReport): string {
  const { report_id: _ignored, ...content } = report
  return stableStringify(content)
}

/** SHA-256 síncrono para validar registros dentro de transações IndexedDB. */
export function computeReportFingerprintSync(report: StudyReport): string {
  return sha256Hex(canonicalStudyReportContent(report))
}

/**
 * Impressão digital SHA-256 do conteúdo normalizado, sem o report_id. Detecta o mesmo
 * relatório gerado de novo com outro UUID.
 */
export async function computeReportFingerprint(report: StudyReport): Promise<string> {
  return computeReportFingerprintSync(report)
}
