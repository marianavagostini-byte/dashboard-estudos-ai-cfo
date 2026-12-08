/*!
 * Persistência dos relatórios v3: funções puras (sem IndexedDB).
 *
 * Monta os registros imutáveis (relatório e confirmação de conclusão), lê o histórico
 * guardado, descarta evidência duplicada, valida pré-requisitos e planeja de forma
 * determinística todas as gravações de uma operação. A gravação atômica fica em
 * studyReportDatabase.ts, que chama estas funções dentro da transação.
 *
 * Regras invariáveis:
 * - Relatórios e confirmações nunca são sobrescritos nem apagados.
 * - Um tópico concluído nunca é rebaixado.
 * - Nenhuma conclusão acontece sem pedido explícito da usuária e veredito suficiente.
 */
import { getCatalogTopicRecord, setCatalogTopicStatus, type StudyRecord, isFreeTopicId, extractFreeTopicTitle, findFreeTopicRecord } from './studyData'
import { getCatalogTopicStatus } from './catalogProgress'
import { findStudyTopic, type TopicStatus } from './studyCatalog'
import { evaluateTopicEvidence, planTopicStatusChange, type TopicEvaluation } from './learningEvidence'
import { canonicalStudyReportContent, computeReportFingerprintSync, validateStudyReport, type StudyReport } from './studyReport'
import { recordSignature, stableStringify } from './syncEngine'
import type { TopicEvidenceProfile } from './topicEvidenceProfiles'
export const reportRecordPrefix = 'gemini-report:'
export const confirmationRecordPrefix = 'topic-completion:'
export const reportRecordKind = 'studyReportV3'
export const confirmationRecordKind = 'topicCompletionConfirmation'

export function isReportRecord(record: StudyRecord): boolean {
  return record.type === 'session' && record.id.startsWith(reportRecordPrefix)
}

export function isConfirmationRecord(record: StudyRecord): boolean {
  return record.type === 'session' && record.id.startsWith(confirmationRecordPrefix)
}

export function reportRecordId(reportId: string): string {
  return `${reportRecordPrefix}${reportId}`
}

/** Conteúdo do relatório sem o report_id, em JSON estável: a base da impressão digital. */
export function reportContentKey(report: StudyReport): string {
  return canonicalStudyReportContent(report)
}

/**
 * Registro do relatório. O conteúdo é determinístico (sem hora de importação nem dado
 * do aparelho): o mesmo relatório importado em dois aparelhos gera registros idênticos,
 * que o servidor reconhece como iguais.
 */
export function buildReportRecord(report: StudyReport, fingerprint: string): StudyRecord {
  if (!/^[0-9a-f]{64}$/.test(fingerprint)) throw new Error('Impressão digital do relatório inválida.')
  const sessionDate = report.session?.started_at ?? report.session?.ended_at ?? ''
  // Sem sessão não há data real a inventar: epoch é o sentinela determinístico
  // já usado na sincronização, e evita timestamp vazio rejeitado pelo Postgres.
  const sessionEndedAt = report.session?.ended_at ?? new Date(0).toISOString()
  return {
    id: reportRecordId(report.report_id),
    type: 'session',
    title: `Relatório de estudo — ${sessionDate.slice(0, 10)}`,
    data: {
      kind: reportRecordKind,
      schemaVersion: '3',
      reportId: report.report_id,
      fingerprint,
      date: sessionDate,
      source: report.source,
      topicIds: JSON.stringify(report.studies.map(({ topic_id: topicId }) => topicId)),
      report: JSON.stringify(report),
    },
    createdAt: sessionEndedAt,
    updatedAt: sessionEndedAt,
  }
}

export interface StoredReportEntry {
  recordId: string
  report: StudyReport
  fingerprint: string
  contentKey: string
  /** ID do relatório canônico quando este tem o mesmo conteúdo de outro (evidência contada uma vez). */
  duplicateOf: string | null
}

export interface StoredReports {
  /** Relatórios canônicos (sem duplicatas de conteúdo), em ordem de report_id. */
  reports: StudyReport[]
  entries: Map<string, StoredReportEntry>
  invalid: { recordId: string; reason: string }[]
}

/**
 * Lê os relatórios guardados. Relatórios com o mesmo conteúdo e IDs diferentes ficam
 * preservados, mas só o de menor report_id conta como evidência; o resultado não depende
 * da ordem de chegada. Registros inválidos são preservados e ignorados com aviso.
 */
export function loadStoredReports(records: readonly StudyRecord[]): StoredReports {
  const parsed: StoredReportEntry[] = []
  const invalid: StoredReports['invalid'] = []
  const candidates = records.filter(isReportRecord).sort((left, right) => left.id.localeCompare(right.id))
  for (const record of candidates) {
    try {
      if (record.data.kind !== reportRecordKind || record.data.schemaVersion !== '3') throw new Error('tipo ou versão desconhecidos')
      if (!/^[0-9a-f]{64}$/.test(record.data.fingerprint ?? '')) throw new Error('impressão digital ausente ou inválida')
      let raw: unknown
      try { raw = JSON.parse(record.data.report ?? '') }
      catch { throw new Error('conteúdo do relatório não é JSON válido') }
      const report = validateStudyReport(raw, { historical: true })
      if (record.id !== reportRecordId(report.report_id) || record.data.reportId !== report.report_id) {
        throw new Error('ID do registro não corresponde ao report_id')
      }
      if (record.data.fingerprint !== computeReportFingerprintSync(report)) {
        throw new Error('impressão digital não corresponde ao conteúdo do relatório')
      }
      parsed.push({ recordId: record.id, report, fingerprint: record.data.fingerprint, contentKey: reportContentKey(report), duplicateOf: null })
    } catch (error) {
      invalid.push({ recordId: record.id, reason: error instanceof Error ? error.message : String(error) })
    }
  }
  const canonicalByContent = new Map<string, StoredReportEntry>()
  for (const entry of [...parsed].sort((left, right) => left.report.report_id.localeCompare(right.report.report_id))) {
    const canonical = canonicalByContent.get(entry.contentKey)
    if (canonical) entry.duplicateOf = canonical.report.report_id
    else canonicalByContent.set(entry.contentKey, entry)
  }
  return {
    reports: [...canonicalByContent.values()].map(({ report }) => report),
    entries: new Map(parsed.map((entry) => [entry.recordId, entry])),
    invalid,
  }
}

export interface StoredConfirmation {
  recordId: string
  topicId: string
  confirmedAt: string
  evaluatorVersion: string
  criteriaSetId: string
}

export function loadConfirmations(records: readonly StudyRecord[]): { confirmations: StoredConfirmation[]; invalid: { recordId: string; reason: string }[] } {
  const confirmations: StoredConfirmation[] = []
  const invalid: { recordId: string; reason: string }[] = []
  for (const record of records.filter(isConfirmationRecord).sort((left, right) => left.id.localeCompare(right.id))) {
    const { kind, topicId, confirmedAt, evaluatorVersion, criteriaSetId, confirmedByUser } = record.data
    const expectedIdPrefix = `${confirmationRecordPrefix}${topicId}:`
    const idSuffix = topicId && record.id.startsWith(expectedIdPrefix)
      ? record.id.slice(expectedIdPrefix.length).trim()
      : ''
    if (kind !== confirmationRecordKind || !topicId || !idSuffix
      || confirmedByUser !== 'true' || !evaluatorVersion || !criteriaSetId || Number.isNaN(Date.parse(confirmedAt ?? ''))) {
      invalid.push({ recordId: record.id, reason: 'confirmação com campos obrigatórios inválidos' })
      continue
    }
    confirmations.push({ recordId: record.id, topicId, confirmedAt, evaluatorVersion, criteriaSetId })
  }
  return { confirmations, invalid }
}

export interface CompletionConflict {
  kind: 'confirmado_sem_conclusao' | 'confirmacao_nao_recebida'
  issue?: 'confirmacao_invalida' | 'topico_divergente' | 'registro_inconsistente' | 'confirmacao_desvinculada'
  topicId: string
  currentStatus: TopicStatus
  topicUpdatedAt: string | null
  confirmationIds: string[]
}

/**
 * Divergências entre confirmações imutáveis e o status atual (por exemplo, depois de uma
 * sincronização em que outra edição do tópico venceu). Apenas detecta: nunca repara.
 */
export function findCompletionConflicts(records: readonly StudyRecord[]): CompletionConflict[] {
  const { confirmations } = loadConfirmations(records)
  const confirmationsById = new Map(confirmations.map((confirmation) => [confirmation.recordId, confirmation]))
  const recordsById = new Map(records.map((record) => [record.id, record]))
  const conflicts: CompletionConflict[] = []
  const byTopic = new Map<string, string[]>()
  for (const { topicId, recordId } of confirmations) byTopic.set(topicId, [...(byTopic.get(topicId) ?? []), recordId])
  for (const [topicId, confirmationIds] of [...byTopic].sort(([left], [right]) => left.localeCompare(right))) {
    const currentStatus = getCatalogTopicStatus(topicId, records)
    const topicRecord = getCatalogTopicRecord(records, topicId)
    if (currentStatus !== 'Concluído') {
      conflicts.push({
        kind: 'confirmado_sem_conclusao',
        topicId,
        currentStatus,
        topicUpdatedAt: topicRecord?.updatedAt ?? null,
        confirmationIds,
      })
    } else if (!topicRecord?.data.completionConfirmationId) {
      conflicts.push({
        kind: 'confirmacao_nao_recebida',
        issue: 'confirmacao_desvinculada',
        topicId,
        currentStatus,
        topicUpdatedAt: topicRecord?.updatedAt ?? null,
        confirmationIds,
      })
    }
  }
  for (const record of records.filter(({ type, data }) => type === 'roadmapStage' && data.topicId && data.completionConfirmationId)) {
    const topicId = record.data.topicId
    const confirmationId = record.data.completionConfirmationId
    const rawConfirmation = recordsById.get(confirmationId)
    const confirmation = confirmationsById.get(confirmationId)
    let issue: CompletionConflict['issue']
    if (record.id !== `roadmap-topic:${topicId}`) issue = 'registro_inconsistente'
    else if (!rawConfirmation) issue = undefined
    else if (!isConfirmationRecord(rawConfirmation) || !confirmation) issue = 'confirmacao_invalida'
    else if (confirmation.topicId !== topicId || !confirmation.recordId.startsWith(`${confirmationRecordPrefix}${topicId}:`)) {
      issue = 'topico_divergente'
    }

    if (issue !== undefined || !confirmation) {
      conflicts.push({
        kind: 'confirmacao_nao_recebida', topicId: record.data.topicId,
        currentStatus: getCatalogTopicStatus(record.data.topicId, records),
        topicUpdatedAt: record.updatedAt,
        ...(issue ? { issue } : {}),
        confirmationIds: [confirmationId],
      })
    }
  }
  const repairDecisions = records.filter((record) =>
    record.type === 'session'
    && record.id.startsWith('topic-completion-repair:')
    && record.data.kind === 'topicCompletionRepairDecision'
    && record.data.confirmedByUser === 'true'
    && !Number.isNaN(Date.parse(record.data.confirmedAt ?? ''))
  )
  return conflicts
    .filter((conflict) => !repairDecisions.some((record) => {
      if (record.data.topicId !== conflict.topicId || record.data.conflictKind !== conflict.kind) return false
      if ((record.data.conflictIssue ?? '') !== (conflict.issue ?? '')) return false
      let decisionConfirmationIds: unknown
      try { decisionConfirmationIds = JSON.parse(record.data.confirmationIds ?? '') }
      catch { return false }
      if (!Array.isArray(decisionConfirmationIds)
        || decisionConfirmationIds.some((id) => typeof id !== 'string')
        || new Set(decisionConfirmationIds).size !== decisionConfirmationIds.length
        || stableStringify([...decisionConfirmationIds].sort()) !== stableStringify([...conflict.confirmationIds].sort())) return false

      if (record.data.statusBefore !== conflict.currentStatus
        || record.data.topicUpdatedAt !== (conflict.topicUpdatedAt ?? '')) return false
      if (record.data.decision === 'manter_status_atual') {
        return record.data.statusAfter === conflict.currentStatus
      }
      return record.data.decision === 'restaurar_conclusao'
        && conflict.kind === 'confirmado_sem_conclusao'
        && conflict.currentStatus === 'Concluído'
        && record.data.statusAfter === 'Concluído'
    }))
    .sort((left, right) =>
      left.topicId.localeCompare(right.topicId)
      || left.kind.localeCompare(right.kind)
      || (left.issue ?? '').localeCompare(right.issue ?? ''),
    )
}

export type PrerequisitesOf = (topicId: string) => readonly string[] | undefined

const catalogPrerequisites: PrerequisitesOf = (topicId) => {
  if (isFreeTopicId(topicId)) {
    // Validar formato do ID livre: livre- seguido de caracteres lowercase, números ou hífens
    const freePart = topicId.replace(/^livre-/, '')
    if (!freePart || !/^[a-z0-9-]+$/.test(freePart) || /^-|-$/.test(freePart)) {
      return undefined // ID livre inválido, vazil ou com caracteres especiais
    }
    return [] // Tópicos livres não têm pré-requisitos
  }
  const resolved = findStudyTopic(topicId)
  return resolved?.topic.prerequisites ?? (resolved ? [] : undefined)
}

/**
 * Valida as dependências dos tópicos a concluir (incluindo pré-requisitos indiretos) e
 * devolve a ordem de conclusão: cada pré-requisito vem antes de quem depende dele.
 * Recusa tópicos ou pré-requisitos inexistentes e ciclos.
 */
export function orderTopicsForCompletion(topicIds: readonly string[], prerequisitesOf: PrerequisitesOf = catalogPrerequisites): string[] {
  const requested = new Set(topicIds)
  if (requested.size !== topicIds.length) throw new Error('A lista de conclusões contém tópicos repetidos.')
  const state = new Map<string, 'visitando' | 'ok'>()
  const visit = (topicId: string, path: string[]) => {
    const current = state.get(topicId)
    if (current === 'ok') return
    if (current === 'visitando') {
      const cycle = [...path.slice(path.indexOf(topicId)), topicId]
      throw new Error(`Ciclo de pré-requisitos detectado: ${cycle.join(' → ')}. Nenhuma alteração foi aplicada.`)
    }
    const prerequisites = prerequisitesOf(topicId)
    if (prerequisites === undefined) {
      throw new Error(path.length
        ? `O pré-requisito ${topicId} (de ${path[path.length - 1]}) não existe no catálogo. Nenhuma alteração foi aplicada.`
        : `O tópico ${topicId} não existe no catálogo atual.`)
    }
    state.set(topicId, 'visitando')
    for (const prerequisite of [...prerequisites].sort()) visit(prerequisite, [...path, topicId])
    state.set(topicId, 'ok')
  }
  for (const topicId of [...requested].sort()) visit(topicId, [])

  // Ordem topológica estável restrita aos tópicos pedidos.
  const ordered: string[] = []
  const placed = new Set<string>()
  const dependsOnRequested = (topicId: string, seen = new Set<string>()): string[] => {
    const found: string[] = []
    for (const prerequisite of prerequisitesOf(topicId) ?? []) {
      if (seen.has(prerequisite)) continue
      seen.add(prerequisite)
      if (requested.has(prerequisite)) found.push(prerequisite)
      found.push(...dependsOnRequested(prerequisite, seen))
    }
    return found
  }
  const place = (topicId: string) => {
    if (placed.has(topicId)) return
    for (const prerequisite of dependsOnRequested(topicId).sort()) place(prerequisite)
    placed.add(topicId)
    ordered.push(topicId)
  }
  for (const topicId of [...requested].sort()) place(topicId)
  return ordered
}

/**
 * Token do estado que a operação considera: todos os relatórios, confirmações e registros
 * de tópicos do catálogo, mais a impressão digital do relatório. Se algo mudar entre a
 * prévia e a gravação (outra aba ou sincronização), o token muda e a gravação é cancelada.
 */
export function computeOperationToken(records: readonly StudyRecord[], fingerprint: string | null): string {
  const relevant = records
    .filter((record) => isReportRecord(record) || isConfirmationRecord(record) || (record.type === 'roadmapStage' && !!record.data.topicId))
    .map((record) => [record.id, recordSignature(record)])
    .sort(([left], [right]) => left.localeCompare(right))
  const pseudoRecord = { id: 'token', type: 'session', title: 'token', data: { fingerprint: fingerprint ?? '', state: stableStringify(relevant) }, createdAt: '', updatedAt: '' } as StudyRecord
  return recordSignature(pseudoRecord)
}

export interface StatusChange {
  topicId: string
  from: TopicStatus
  to: TopicStatus
  reason: string
}

export interface OperationPlan {
  outcome: 'aplicar' | 'ja_importado'
  token: string
  reportId: string | null
  /** Registros novos e imutáveis (relatório e confirmações): gravados com add, nunca put. */
  adds: StudyRecord[]
  /** Registros de tópico atualizados (histórico preservado por setCatalogTopicStatus). */
  puts: StudyRecord[]
  evaluations: TopicEvaluation[]
  statusChanges: StatusChange[]
  confirmations: { topicId: string; recordId: string }[]
  conflicts: CompletionConflict[]
  warnings: string[]
}

export interface PlanOperationInput {
  records: readonly StudyRecord[]
  /** Relatório já validado (modo estrito) ou null para confirmar conclusões com o histórico. */
  report: StudyReport | null
  /** SHA-256 calculado antes da transação; obrigatório quando há relatório. */
  fingerprint: string | null
  /** Tópicos cuja conclusão a usuária confirmou explicitamente. */
  confirmCompletion: readonly string[]
  /** Momento da operação (ISO) e data local (AAAA-MM-DD) da conclusão. */
  now: string
  today: string
  newConfirmationId: (topicId: string) => string
  profiles?: Readonly<Record<string, TopicEvidenceProfile>>
  prerequisitesOf?: PrerequisitesOf
}

function topicMeta(topicId: string) {
  // Verificar se é um tópico livre
  if (isFreeTopicId(topicId)) {
    const title = extractFreeTopicTitle(topicId)
    return { id: topicId, title, phaseId: 'livres', subjectId: 'livres' }
  }
  const resolved = findStudyTopic(topicId)
  if (!resolved) return { id: topicId, title: topicId, phaseId: 'livres', subjectId: 'livres' }
  return { id: resolved.topic.id, title: resolved.topic.title, phaseId: resolved.phase.id, subjectId: resolved.subject.id }
}

/**
 * Planeja uma operação completa. Puro e síncrono: pode rodar dentro da transação. Lança
 * erro (e nada deve ser gravado) em conflito, duplicata, pré-requisito inválido ou
 * conclusão sem veredito suficiente.
 */
export function planStudyReportOperation(input: PlanOperationInput): OperationPlan {
  const { records, report, fingerprint, now, today, profiles } = input
  if (report && !fingerprint) throw new Error('A impressão digital do relatório é obrigatória.')
  if (!report && input.confirmCompletion.length === 0) throw new Error('Nada a fazer: informe um relatório ou tópicos a concluir.')
  if (Number.isNaN(Date.parse(now)) || !/^\d{4}-\d{2}-\d{2}$/.test(today)) throw new Error('Data da operação inválida.')

  const stored = loadStoredReports(records)
  const storedConfirmations = loadConfirmations(records)
  const token = computeOperationToken(records, fingerprint)
  const recordIds = new Set(records.map(({ id }) => id))
  const warnings: string[] = []
  for (const { recordId, reason } of [...stored.invalid, ...storedConfirmations.invalid]) {
    warnings.push(`Registro ${recordId} preservado e ignorado: ${reason}.`)
  }
  for (const entry of stored.entries.values()) {
    if (entry.duplicateOf) warnings.push(`Relatório ${entry.report.report_id} tem o mesmo conteúdo de ${entry.duplicateOf}; preservado e contado uma única vez.`)
  }

  let outcome: OperationPlan['outcome'] = 'aplicar'
  let reports = stored.reports
  const adds: StudyRecord[] = []
  if (report) {
    const recordId = reportRecordId(report.report_id)
    const contentKey = reportContentKey(report)
    if (recordIds.has(recordId)) {
      const existing = stored.entries.get(recordId)
      const existingRecord = records.find(({ id }) => id === recordId)!
      if (!existing || existing.contentKey !== contentKey || existingRecord.data.fingerprint !== fingerprint) {
        throw new Error(`Conflito: o relatório ${report.report_id} já existe com conteúdo diferente. O registro existente foi preservado e nada foi gravado.`)
      }
      if (input.confirmCompletion.length > 0) {
        throw new Error(`O relatório ${report.report_id} já foi importado; confirme as conclusões separadamente. Nada foi gravado.`)
      }
      outcome = 'ja_importado'
    } else {
      const sameContent = [...stored.entries.values()].find((entry) => entry.contentKey === contentKey)
      if (sameContent) {
        throw new Error(`Relatório duplicado: o mesmo conteúdo já foi importado como ${sameContent.report.report_id}. Nada foi gravado.`)
      }
      adds.push(buildReportRecord(report, fingerprint!))
      reports = [...reports, report]
    }
  }

  const currentStatus = (topicId: string) => getCatalogTopicStatus(topicId, records)
  const projected = new Map<string, TopicStatus>()
  const statusOf = (topicId: string) => projected.get(topicId) ?? currentStatus(topicId)
  const evaluate = (topicId: string) => evaluateTopicEvidence({ topicId, reports, currentStatus: currentStatus(topicId), statusOf, profiles })

  // Verificar se tópicos livres têm registro existente (apenas para confirmação isolada,
  // sem relatório). Importações com relatório são permitidas para criar o registro.
  if (report === null && input.confirmCompletion.some((topicId) => isFreeTopicId(topicId))) {
    for (const topicId of input.confirmCompletion) {
      if (isFreeTopicId(topicId)) {
        const freeTopicRecord = findFreeTopicRecord(records, topicId)
        if (!freeTopicRecord) {
          throw new Error(`Tópico livre "${topicId}" não encontrado nos registros. Importe um relatório com este tópico primeiro para registrá-lo, ou registre-o explicitamente.`)
        }
      }
    }
  }

  const evaluations = new Map<string, TopicEvaluation>()
  const statusChanges: StatusChange[] = []
  const confirmations: OperationPlan['confirmations'] = []
  const puts = new Map<string, StudyRecord>()
  const writeTopic = (topicId: string, status: TopicStatus, reason: string, confirmationId?: string) => {
    const from = currentStatus(topicId)
    if (from === 'Concluído') throw new Error(`O tópico ${topicId} já está concluído e não pode ser alterado por importação.`)
    const existing = getCatalogTopicRecord(records, topicId)
    const updated = setCatalogTopicStatus(topicMeta(topicId), existing, status as 'Em andamento' | 'Concluído', today, now)
    if (confirmationId) updated.data.completionConfirmationId = confirmationId
    puts.set(topicId, updated)
    statusChanges.push({ topicId, from, to: status, reason })
  }

  if (outcome === 'aplicar') {
    const order = orderTopicsForCompletion(input.confirmCompletion, input.prerequisitesOf)
    for (const topicId of order) {
      if (currentStatus(topicId) === 'Concluído') throw new Error(`O tópico ${topicId} já está concluído; não há conclusão a confirmar. Nada foi gravado.`)
      const evaluation = evaluate(topicId)
      evaluations.set(topicId, evaluation)
      if (!evaluation.eligibleForConfirmation) {
        const pending = evaluation.checklist.filter(({ met }) => !met).map(({ label, detail }) => `${label} (${detail})`)
        throw new Error(`O tópico ${topicId} não pode ser concluído: ${pending.join('; ')}. Nada foi gravado.`)
      }
      planTopicStatusChange({ currentStatus: currentStatus(topicId), evaluation, suggestedStatus: 'Concluído', userConfirmedCompletion: true })
      const confirmationId = input.newConfirmationId(topicId)
      if (!confirmationId.startsWith(`${confirmationRecordPrefix}${topicId}:`)) throw new Error('ID de confirmação inválido.')
      adds.push({
        id: confirmationId,
        type: 'session',
        title: `Conclusão confirmada — ${topicMeta(topicId).title}`,
        data: {
          kind: confirmationRecordKind,
          schemaVersion: '1',
          topicId,
          confirmedAt: now,
          confirmedByUser: 'true',
          completionDate: today,
          statusBefore: currentStatus(topicId),
          verdict: evaluation.verdict,
          evaluatorVersion: evaluation.evaluatorVersion,
          criteriaSetId: evaluation.criteriaSetId,
          level: String(evaluation.level),
          provisionalLevel: String(evaluation.provisionalLevel),
          provisionalCriteria: String(evaluation.provisionalCriteria),
          criteriaSource: evaluation.criteriaSource,
          checklist: JSON.stringify(evaluation.checklist),
          evidenceIds: JSON.stringify(evaluation.evidenceIds),
          reportIds: JSON.stringify([...new Set(evaluation.evidenceIds.map((id) => id.split(':')[0]))].sort()),
          triggeredByReportId: report?.report_id ?? '',
        },
        createdAt: now,
        updatedAt: now,
      })
      confirmations.push({ topicId, recordId: confirmationId })
      writeTopic(topicId, 'Concluído', 'Evidências suficientes e conclusão confirmada pela usuária.', confirmationId)
      projected.set(topicId, 'Concluído')
    }

    for (const study of report?.studies ?? []) {
      const topicId = study.topic_id
      if (puts.has(topicId)) continue
      const evaluation = evaluate(topicId)
      evaluations.set(topicId, evaluation)
      const plan = planTopicStatusChange({ currentStatus: currentStatus(topicId), evaluation, suggestedStatus: study.suggested_status, userConfirmedCompletion: false })
      if (plan.status) writeTopic(topicId, plan.status, plan.reason)
    }
  } else {
    for (const study of report?.studies ?? []) evaluations.set(study.topic_id, evaluate(study.topic_id))
  }

  for (const record of adds) {
    if (recordIds.has(record.id)) throw new Error(`O registro ${record.id} já existe e não pode ser sobrescrito. Nada foi gravado.`)
  }
  for (const record of puts.values()) {
    const before = getCatalogTopicRecord(records, record.data.topicId)
    if (before?.data.status === 'Concluído' && record.data.status !== 'Concluído') throw new Error('Rebaixamento de tópico concluído bloqueado.')
  }

  const conflicts = findCompletionConflicts(records)
  if (conflicts.length) warnings.push(`${conflicts.length} divergência(s) entre confirmações e status atual; nenhuma foi reparada automaticamente.`)
  for (const evaluation of evaluations.values()) warnings.push(...evaluation.warnings.map((warning) => `${evaluation.topicId}: ${warning}`))

  return {
    outcome,
    token,
    reportId: report?.report_id ?? null,
    adds,
    puts: [...puts.values()],
    evaluations: [...evaluations.values()].sort((left, right) => left.topicId.localeCompare(right.topicId)),
    statusChanges,
    confirmations,
    conflicts,
    warnings,
  }
}
