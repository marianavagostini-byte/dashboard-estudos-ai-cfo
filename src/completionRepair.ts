import { findStudyTopic } from './studyCatalog'
import { getCatalogTopicRecord, setCatalogTopicStatus, type StudyRecord } from './studyData'
import { getCatalogTopicStatus } from './catalogProgress'
import { findCompletionConflicts, type CompletionConflict } from './studyReportStore'
import { recordSignature, stableStringify } from './syncEngine'

export const completionRepairRecordPrefix = 'topic-completion-repair:'
export const completionRepairRecordKind = 'topicCompletionRepairDecision'

export type CompletionRepairDecision = 'restaurar_conclusao' | 'manter_status_atual'

export interface CompletionRepairPreview {
  token: string
  conflict: CompletionConflict
  decision: CompletionRepairDecision
  add: StudyRecord | null
  put: StudyRecord | null
  warnings: string[]
}

function prerequisitesMet(
  topicId: string,
  records: readonly StudyRecord[],
  visiting = new Set<string>(),
  completed = new Set<string>(),
): boolean {
  if (visiting.has(topicId)) return false
  if (completed.has(topicId)) return true
  const topic = findStudyTopic(topicId)?.topic
  if (!topic) return false
  visiting.add(topicId)
  const valid = (topic.prerequisites ?? []).every((id) =>
    getCatalogTopicStatus(id, records) === 'Concluído'
    && prerequisitesMet(id, records, visiting, completed),
  )
  visiting.delete(topicId)
  if (valid) completed.add(topicId)
  return valid
}

export function unresolvedCompletionConflicts(records: readonly StudyRecord[]): CompletionConflict[] {
  return findCompletionConflicts(records)
}

export function computeCompletionRepairToken(records: readonly StudyRecord[], conflict: CompletionConflict): string {
  const relevant = records
    .filter((record) =>
      record.id.startsWith('topic-completion:')
      || record.id.startsWith(completionRepairRecordPrefix)
      || (record.type === 'roadmapStage' && record.data.topicId === conflict.topicId),
    )
    .map((record) => [record.id, recordSignature(record)])
    .sort(([left], [right]) => left.localeCompare(right))
  const pseudo = { id: 'completion-repair-token', type: 'session', title: 'token',
    data: { conflict: stableStringify(conflict), state: stableStringify(relevant) },
    createdAt: '', updatedAt: '' } as StudyRecord
  return recordSignature(pseudo)
}

export interface CompletionRepairPlanInput {
  records: readonly StudyRecord[]
  conflict: CompletionConflict
  decision: CompletionRepairDecision
  now: string
  today: string
  newDecisionId: () => string
}

export function planCompletionRepair(input: CompletionRepairPlanInput): CompletionRepairPreview {
  if (Number.isNaN(Date.parse(input.now)) || !/^\d{4}-\d{2}-\d{2}$/.test(input.today)) {
    throw new Error('Data da decisão de reparo inválida.')
  }
  const pending = unresolvedCompletionConflicts(input.records)
  const conflict = pending.find((item) =>
    item.kind === input.conflict.kind
    && item.topicId === input.conflict.topicId
    && item.issue === input.conflict.issue
    && stableStringify([...item.confirmationIds].sort()) === stableStringify([...input.conflict.confirmationIds].sort()),
  )
  if (!conflict) throw new Error('Este conflito não está mais pendente. Nenhuma alteração foi aplicada.')

  const resolved = findStudyTopic(conflict.topicId)
  if (!resolved) throw new Error('O tópico do conflito não existe no catálogo atual.')

  let put: StudyRecord | null = null
  const warnings: string[] = []
  if (input.decision === 'restaurar_conclusao') {
    if (conflict.kind !== 'confirmado_sem_conclusao') {
      throw new Error('Só uma confirmação existente pode restaurar uma conclusão; confirmação ausente não pode ser fabricada.')
    }
    if (!prerequisitesMet(conflict.topicId, input.records)) {
      throw new Error('Não é possível restaurar a conclusão: há pré-requisitos atuais pendentes.')
    }
    const existing = getCatalogTopicRecord(input.records, conflict.topicId)
    put = setCatalogTopicStatus({
      id: resolved.topic.id,
      title: resolved.topic.title,
      phaseId: resolved.phase.id,
      subjectId: resolved.subject.id,
    }, existing, 'Concluído', input.today, input.now)
  } else if (input.decision !== 'manter_status_atual') {
    throw new Error('Decisão de reparo inválida.')
  } else {
    warnings.push('A divergência foi registrada como decisão humana; nenhum status foi alterado.')
  }

  const id = input.newDecisionId()
  if (!id.startsWith(completionRepairRecordPrefix)) throw new Error('ID de decisão de reparo inválido.')
  const topicTitle = resolved.topic.title
  const add: StudyRecord = {
    id,
    type: 'session',
    title: `Decisão de reparo — ${topicTitle}`,
    data: {
      kind: completionRepairRecordKind,
      schemaVersion: '1',
      topicId: conflict.topicId,
      conflictKind: conflict.kind,
      conflictIssue: conflict.issue ?? '',
      decision: input.decision,
      confirmedAt: input.now,
      confirmedByUser: 'true',
      statusBefore: conflict.currentStatus,
      statusAfter: input.decision === 'restaurar_conclusao' ? 'Concluído' : conflict.currentStatus,
      topicUpdatedAt: conflict.topicUpdatedAt ?? '',
      confirmationIds: JSON.stringify(conflict.confirmationIds),
    },
    createdAt: input.now,
    updatedAt: input.now,
  }
  return {
    token: computeCompletionRepairToken(input.records, conflict),
    conflict,
    decision: input.decision,
    add,
    put,
    warnings,
  }
}
