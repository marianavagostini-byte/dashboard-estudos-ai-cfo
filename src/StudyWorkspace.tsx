import { useEffect, useRef, useState, type DragEvent, type FormEvent } from 'react'
import type { AppSettings, RoadmapModule, RoadmapStage, RoadmapStatus, StudyRecord } from './studyData'
import {
  getRoadmapStageContent,
  getRecommendedRoadmapStage,
  getRoadmapStageRecord,
  getLocalDate,
  parseBackupJson,
  previewBackupImport,
  roadmapStatuses,
  type BackupFile,
  type BackupImportPreview,
} from './studyData'
import { parseStudySessionJson, type StudySession } from './studySession'
import {
  exportData,
  importData,
  importStudySession,
  importTopicStudySession,
  loadSettings,
  saveRoadmapStageStatus,
  saveReviewedStage,
  saveRecord,
} from './studyDatabase'
import { learningRoadmap, roadmapStages } from './learningRoadmap'
import { getStudyLesson } from './studyCurriculum'
import { downloadBackupFile, downloadTextFile } from './backupDownload'
import { formatStudyContext } from './studyContext'
import { StudyCatalogWorkspace } from './StudyCatalogWorkspace'
import { listOfficialTopicEntries } from './catalogProgress'
import { simulateProgressMigration } from './progressMigration'
import { parseTopicStudySessionJson, type TopicStudySession } from './studyTopicSession'
import { findStudyTopic } from './studyCatalog'
import { parseStudyReportJson, studyReportLimits } from './studyReport'
import type { StudyReport } from './studyReport'
import { previewStudyReport, importStudyReport } from './studyReportDatabase'
import type { OperationPlan, CompletionConflict } from './studyReportStore'
import { loadStoredReports } from './studyReportStore'
import { previewCompletionRepair, applyCompletionRepair, listCompletionRepairs } from './completionRepairDatabase'
import type { CompletionRepairDecision, CompletionRepairPreview } from './completionRepair'

export type WorkspaceSection = 'roadmap' | 'projects' | 'materials' | 'settings' | 'livres'

function getModuleMaterials(module: (typeof learningRoadmap)[number]) {
  const resources = new Map<string, { resource: RoadmapStage['resources'][number]; stages: string[] }>()
  for (const stage of module.stages) {
    for (const resource of stage.resources) {
      const existing = resources.get(resource.url)
      if (existing) existing.stages.push(stage.title)
      else resources.set(resource.url, { resource, stages: [stage.title] })
    }
  }
  return [...resources.values()]
}

function getSessionHistoryDetails(record: StudyRecord): {
  moduleIds: string[]
  exerciseCount: number
  git: { commit_hash: string | null; push_status: string }
  nextSteps: string[]
} | undefined {
  try {
    const modules: unknown = JSON.parse(record.data.modules)
    const exercises: unknown = JSON.parse(record.data.exercises)
    const git: unknown = JSON.parse(record.data.git)
    const nextSteps: unknown = JSON.parse(record.data.nextSteps)
    if (
      !Array.isArray(modules) ||
      !modules.every((module) => typeof module === 'object' && module !== null && 'id' in module && typeof module.id === 'string') ||
      !Array.isArray(exercises) ||
      !git ||
      typeof git !== 'object' ||
      !Array.isArray(nextSteps) ||
      !nextSteps.every((step) => typeof step === 'string')
    ) return undefined
    const gitData = git as Record<string, unknown>
    return {
      moduleIds: modules.map(({ id }: { id: string }) => id),
      exerciseCount: exercises.length,
      git: {
        commit_hash: typeof gitData.commit_hash === 'string'
          ? gitData.commit_hash
          : null,
        push_status: typeof gitData.push_status === 'string'
          ? gitData.push_status
          : 'desconhecido',
      },
      nextSteps,
    }
  } catch (error) {
    if (error instanceof SyntaxError) return undefined
    throw error
  }
}

function getTopicSessionHistoryDetails(record: StudyRecord): Array<{ topicId: string; status: string }> | undefined {
  try {
    const value: unknown = JSON.parse(record.data.topicUpdates ?? '')
    if (!Array.isArray(value)) return undefined
    return value.map((item) => {
      if (!item || typeof item !== 'object' || !('topic_id' in item) || typeof item.topic_id !== 'string'
        || !('proposed_status' in item) || typeof item.proposed_status !== 'string') throw new Error('invalid')
      return { topicId: item.topic_id, status: item.proposed_status }
    })
  } catch {
    return undefined
  }
}

function StatusButtons({
  value,
  onChange,
  label,
  disabled = false,
}: {
  value: RoadmapStatus
  onChange: (status: RoadmapStatus) => void
  label: string
  disabled?: boolean
}) {
  return (
    <div className="stage-status-options" role="group" aria-label={label}>
      {roadmapStatuses.map((status) => (
        <button
          className={`stage-status-option${value === status ? ' active' : ''}`}
          key={status}
          type="button"
          aria-pressed={value === status}
          disabled={disabled}
          onClick={() => onChange(status)}
        >
          <span aria-hidden="true">{status === 'Não iniciado' ? '○' : status === 'Em andamento' ? '◷' : status === 'Treinando' ? '⚒' : '✓'}</span>
          {status}
        </button>
      ))}
    </div>
  )
}

function StageDetail({
  stage,
  module,
  record,
  onStatus,
  onReview,
  isSaving,
}: {
  stage: RoadmapStage
  module: RoadmapModule
  record?: StudyRecord
  onStatus: (stage: RoadmapStage, status: RoadmapStatus) => void
  onReview: (record: StudyRecord) => void
  isSaving: boolean
}) {
  const content = getRoadmapStageContent(module, stage)
  const lesson = getStudyLesson(stage.id)
  const status = roadmapStatuses.find((item) => item === record?.data.status) ?? 'Não iniciado'
  const isDue = !!record?.data.nextReviewDate && record.data.nextReviewDate <= getLocalDate()
  const videos = stage.resources.slice(0, 2)
  const documentation = stage.resources.slice(2)

  return (
    <article className="dashboard-panel stage-detail" aria-labelledby="selected-stage-title">
      <div className="section-heading">
        <div><span className="eyebrow">{module.title}</span><h3 id="selected-stage-title">{stage.title}</h3></div>
        <span className={`status-badge status-${statusClass(status)}`}>{status}</span>
      </div>
      <p className="muted-note">{content.summary}</p>
      <section className="stage-content-block">
        <span className="stage-content-label">Conceitos essenciais</span>
        <p>{content.concepts}</p>
      </section>
      {content.objective && (
        <section className="stage-content-block">
          <span className="stage-content-label">Objetivo desta etapa</span>
          <p>{content.objective}</p>
        </section>
      )}
      <section className="stage-content-block">
        <span className="stage-content-label">Atividade desta etapa</span>
        <p>{content.activity}</p>
      </section>
      {lesson && (
        <section className="study-lesson" aria-labelledby="lesson-title">
          <div className="section-heading">
            <div><span className="eyebrow">Aula do projeto · versão {lesson.schemaVersion}</span><h4 id="lesson-title">{lesson.title}</h4></div>
          </div>
          <section className="stage-content-block">
            <span className="stage-content-label">Objetivos de aprendizagem</span>
            <ul>{lesson.objectives.map((item) => <li key={item}>{item}</li>)}</ul>
          </section>
          <section className="stage-content-block">
            <span className="stage-content-label">Pré-requisitos</span>
            <ul>{lesson.prerequisites.map((item) => <li key={item}>{item}</li>)}</ul>
          </section>
          {lesson.explanation.map(({ heading, body }) => (
            <section className="stage-content-block" key={heading}>
              <span className="stage-content-label">{heading}</span><p>{body}</p>
            </section>
          ))}
          {lesson.examples.map((example) => (
            <section className="stage-content-block lesson-example" key={example.title}>
              <span className="stage-content-label">Exemplo · {example.language}</span>
              <h5>{example.title}</h5><p>{example.explanation}</p>
              <pre><code>{example.code}</code></pre>
              {example.expectedOutput && <p><strong>Resultado esperado:</strong> {example.expectedOutput}</p>}
              {example.tests && <p><strong>Como testar:</strong> {example.tests}</p>}
            </section>
          ))}
          <section className="stage-content-block">
            <span className="stage-content-label">Prática guiada</span><p>{lesson.guidedPractice.prompt}</p>
            <ol>{lesson.guidedPractice.steps.map((item) => <li key={item}>{item}</li>)}</ol>
            <strong>Pontos de verificação</strong>
            <ul>{lesson.guidedPractice.checkpoints.map((item) => <li key={item}>{item}</li>)}</ul>
          </section>
          {lesson.independentExercises.map((exercise, index) => (
            <section className="stage-content-block" key={exercise.prompt}>
              <span className="stage-content-label">Exercício independente {index + 1}</span><p>{exercise.prompt}</p>
              <strong>Restrições</strong><ul>{exercise.constraints.map((item) => <li key={item}>{item}</li>)}</ul>
              <strong>Critérios de avaliação</strong><ul>{exercise.acceptanceCriteria.map((item) => <li key={item}>{item}</li>)}</ul>
            </section>
          ))}
          <section className="stage-content-block">
            <span className="stage-content-label">Revisão</span>
            <ul>{lesson.reviewQuestions.map((item) => <li key={item}>{item}</li>)}</ul>
          </section>
          <section className="stage-content-block">
            <span className="stage-content-label">Critérios de conclusão</span>
            <ul>{lesson.completionCriteria.map((item) => <li key={item}>{item}</li>)}</ul>
          </section>
        </section>
      )}
      <section className="stage-content-block">
        <span className="stage-content-label">Recursos externos de apoio</span>
        <div className="resource-list">
          {videos.map((resource, index) => (
            <article className={`resource-card resource-${index === 0 ? 'pt' : 'en'}`} key={resource.url}>
              <span className="resource-language">{index === 0 ? '🇧🇷 Português' : '🇺🇸 English'}</span>
              <strong>{resource.title}</strong>
              <span>{resource.author}</span>
              <a className="small-button resource-open-button" href={resource.url} target="_blank" rel="noopener noreferrer">Abrir Recurso</a>
            </article>
          ))}
          {documentation.map((resource) => (
            <article className="resource-card resource-documentation" key={resource.url}>
              <span className="resource-language">Documentação</span>
              <strong>{resource.title}</strong>
              <span>{resource.author}</span>
              <a className="small-button resource-open-button" href={resource.url} target="_blank" rel="noopener noreferrer">Abrir Recurso</a>
            </article>
          ))}
        </div>
      </section>
      <section className="stage-content-block stage-progress-block">
        <span className="stage-content-label">Seu progresso</span>
        <StatusButtons value={status} label={`Progresso de ${stage.title}`} disabled={isSaving} onChange={(next) => onStatus(stage, next)} />
        {record?.data.nextReviewDate && (
          <div className="review-inline">
            <span>Próxima revisão: {new Date(`${record.data.nextReviewDate}T12:00:00`).toLocaleDateString('pt-BR')}</span>
            {isDue && <button className="small-button" type="button" onClick={() => onReview(record)}>Registrar revisão</button>}
          </div>
        )}
      </section>
    </article>
  )
}

function statusClass(status: RoadmapStatus): string {
  if (status === 'Concluído') return 'complete'
  if (status === 'Em andamento') return 'in-progress'
  if (status === 'Treinando') return 'training'
  return 'not-started'
}

type StudyReportPreview =
  | { kind: 'roadmap'; session: StudySession }
  | { kind: 'topics'; session: TopicStudySession }
  | { kind: 'gemini'; report: StudyReport; operation: OperationPlan }

interface StudyReportSummary {
  studied: string[]
  practiced: string[]
  toLearn: string[]
  progress: string[]
  stoppedAt: string
  nextSteps: string[]
  notes: string[]
  updatesProgress: boolean
}

function getStudyReportSummary(preview: StudyReportPreview): StudyReportSummary {
  if (preview.kind === 'gemini') {
    const topicTitle = (topicId: string) => findStudyTopic(topicId)?.topic.title ?? topicId
    const studied = preview.report.studies.map(({ topic_id: topicId }) => topicTitle(topicId))
    const practiced = preview.report.studies.flatMap((study) => [
      ...study.exercises
        .filter(({ attempted }) => attempted)
        .map((exercise) => `${topicTitle(study.topic_id)} — ${exercise.description}`),
      ...study.demonstrations.map((demonstration) => `${topicTitle(study.topic_id)} — ${demonstration.description}`),
    ])
    const progress = preview.operation.statusChanges.map(({ topicId, to }) => `${topicTitle(topicId)}: ${to}`)
    return {
      studied,
      practiced,
      toLearn: preview.report.studies.flatMap(({ difficulties }) => difficulties),
      progress,
      stoppedAt: studied.at(-1) ?? '',
      nextSteps: preview.report.next_step ? [preview.report.next_step.description] : [],
      notes: preview.report.notes,
      updatesProgress: progress.length > 0,
    }
  }

  if (preview.kind === 'topics') {
    const { session } = preview
    const topicTitle = (topicId: string) => findStudyTopic(topicId)?.topic.title ?? 'Assunto'
    const studied = session.topic_updates.map(({ topic_id: topicId }) => topicTitle(topicId))
    const practiced = session.topic_updates
      .filter(({ exercise }) => exercise?.attempted)
      .map(({ topic_id: topicId, exercise }) => `${topicTitle(topicId)} — ${exercise?.description ?? 'Exercício'}`)
    const progress = session.topic_updates.map(({ topic_id: topicId, proposed_status: status }) =>
      `${topicTitle(topicId)}: ${status}`,
    )
    return {
      studied,
      practiced,
      toLearn: [],
      progress,
      stoppedAt: studied.at(-1) ?? '',
      nextSteps: [],
      notes: session.notes,
      updatesProgress: progress.length > 0,
    }
  }

  const { session } = preview
  const moduleTitle = (moduleId: string) => learningRoadmap.find(({ id }) => id === moduleId)?.title ?? ''
  const studied = session.modules.flatMap(({ id, topics_studied: topics }) =>
    topics.filter(({ explained }) => explained).map(({ topic }) => `${topic} · ${moduleTitle(id)}`),
  )
  const practiced = [
    ...session.modules.flatMap(({ id, topics_studied: topics }) =>
      topics.filter(({ practiced: didPractice }) => didPractice).map(({ topic }) => `${topic} · ${moduleTitle(id)}`),
    ),
    ...session.exercises.filter(({ attempted }) => attempted).map(({ title }) => title),
  ]
  const progress = session.roadmap_updates.map(({ stage_id: stageId, status }) => {
    const module = learningRoadmap.find((item) => item.stages.some(({ id }) => id === stageId))
    const stage = module?.stages.find(({ id }) => id === stageId)
    return `${stage?.title ?? 'Etapa'}: ${status}`
  })
  const lastStudy = session.modules.flatMap((module) =>
    module.topics_studied.map(({ topic }) => ({ topic, moduleId: module.id })),
  ).at(-1)
  return {
    studied,
    practiced,
    toLearn: session.next_steps.slice(1),
    progress,
    stoppedAt: lastStudy
      ? `${lastStudy.topic} · ${moduleTitle(lastStudy.moduleId)}`
      : '',
    nextSteps: session.next_steps,
    notes: session.notes,
    updatesProgress: progress.length > 0,
  }
}

function ReportSummary({
  preview,
  registered = false,
}: {
  preview: StudyReportPreview
  registered?: boolean
}) {
  const summary = getStudyReportSummary(preview)
  const notReported = 'Não informado neste relatório.'
  const list = (items: string[]) => items.length > 0
    ? <ul>{items.map((item, index) => <li key={`${item}-${index}`}>{item}</li>)}</ul>
    : <p>{notReported}</p>
  const hasEvidence = preview.kind === 'topics'
    ? preview.session.topic_updates.length > 0 || summary.notes.length > 0
    : preview.kind === 'gemini'
      ? preview.report.studies.length > 0 || summary.notes.length > 0
      : preview.session.modules.some(({ topics_studied: topics }) => topics.length > 0)
        || preview.session.exercises.length > 0
        || preview.session.artifacts.length > 0
        || preview.session.tests.length > 0
        || preview.session.roadmap_updates.length > 0
        || summary.notes.length > 0

  return (
    <section className="report-summary" aria-labelledby="report-summary-title">
      <div className="report-summary-heading">
        <h4 id="report-summary-title">{registered ? 'Resumo dos estudos registrados' : 'Confira o resumo'}</h4>
        <span>{registered ? 'Registrado' : 'Prévia'}</span>
      </div>
      <div className="report-summary-grid">
        <div><h5>O que estudei</h5>{list(summary.studied)}</div>
        <div><h5>O que pratiquei</h5>{list(summary.practiced)}</div>
        <div><h5>O que ainda preciso aprender</h5>{list(summary.toLearn)}</div>
        <div>
          <h5>{registered ? 'Meu progresso atualizado' : 'Progresso proposto'}</h5>
          {summary.updatesProgress ? list(summary.progress) : <p>Nenhuma alteração de progresso neste relatório.</p>}
        </div>
      </div>
      <div className="report-follow-up">
        <div><span>Onde parei</span><strong>{summary.stoppedAt || notReported}</strong></div>
        <div><span>Próximo passo</span><strong>{summary.nextSteps[0] ?? notReported}</strong></div>
      </div>
      <p className="report-evidence-note">
        {preview.kind === 'gemini'
          ? 'Critérios e evidências avaliados aparecem na prévia abaixo.'
          : `Revisão: ${notReported} Domínio demonstrado: ${notReported}`}
      </p>
      {hasEvidence && (
        <details className="report-notes">
          <summary>Anotações e evidências</summary>
          {preview.kind === 'topics' && (
            <ul>{preview.session.topic_updates.map((update, index) => (
              <li key={`${update.topic_id}-${index}`}>
                <strong>{findStudyTopic(update.topic_id)?.topic.title ?? 'Assunto'}:</strong> {update.justification}
                {update.exercise && ` Exercício: ${update.exercise.description}; tentativa ${update.exercise.attempted ? 'realizada' : 'não informada'}; resultado ${update.exercise.result ?? 'não informado'}.`}
              </li>
            ))}</ul>
          )}
          {preview.kind === 'gemini' && preview.report.studies.map((study) => (
            <div key={study.topic_id}>
              <h5>{findStudyTopic(study.topic_id)?.topic.title ?? study.topic_id}</h5>
              {study.subtopics.length > 0 && <ul>{study.subtopics.map((subtopic) => (
                <li key={subtopic.id}>{subtopic.title} · {subtopic.coverage}</li>
              ))}</ul>}
              {study.content_studied.length > 0 && <p>Conteúdo: {study.content_studied.join('; ')}</p>}
              {study.consolidated.length > 0 && <p>Consolidado: {study.consolidated.join('; ')}</p>}
              {study.difficulties.length > 0 && <p>Dificuldades: {study.difficulties.join('; ')}</p>}
              {study.exercises.length > 0 && <ul>{study.exercises.map((exercise) => (
                <li key={exercise.id}>{exercise.description} · tentativa: {exercise.attempted ? 'sim' : 'não'} · resultado: {exercise.result}</li>
              ))}</ul>}
              {study.demonstrations.length > 0 && <ul>{study.demonstrations.map((demonstration, index) => (
                <li key={`${demonstration.type}-${index}`}>{demonstration.type}: {demonstration.description}</li>
              ))}</ul>}
            </div>
          ))}
          {preview.kind === 'roadmap' && (
            <>
              {preview.session.modules.map((module) => (
                <div key={module.id}>
                  <h5>{learningRoadmap.find(({ id }) => id === module.id)?.title ?? 'Assunto'}</h5>
                  <ul>{module.topics_studied.map((topic, index) => (
                    <li key={`${topic.topic}-${index}`}>{topic.topic} · explicado: {topic.explained ? 'sim' : 'não'} · praticado: {topic.practiced ? 'sim' : 'não'}</li>
                  ))}</ul>
                </div>
              ))}
              {preview.session.exercises.length > 0 && (
                <div>
                  <h5>Exercícios</h5>
                  <ul>{preview.session.exercises.map((exercise, index) => (
                    <li key={`${exercise.title}-${index}`}>
                      {exercise.title} · tentativa: {exercise.attempted ? 'sim' : 'não'} · resolvido: {exercise.resolved ? 'sim' : 'não'} · resultado: {exercise.result ?? 'não informado'}
                    </li>
                  ))}</ul>
                </div>
              )}
              {preview.session.roadmap_updates.length > 0 && (
                <div>
                  <h5>Atualizações de progresso</h5>
                  <ul>{preview.session.roadmap_updates.map((update) => {
                    const module = learningRoadmap.find((item) => item.stages.some(({ id }) => id === update.stage_id))
                    const stage = module?.stages.find(({ id }) => id === update.stage_id)
                    return <li key={update.stage_id}>{stage?.title ?? 'Etapa'}: {update.status} · {update.justification}</li>
                  })}</ul>
                </div>
              )}
              {preview.session.artifacts.length > 0 && (
                <div><h5>Arquivos registrados</h5><ul>{preview.session.artifacts.map((item) => <li key={item.path}>{item.path} · {item.description}</li>)}</ul></div>
              )}
              {preview.session.tests.length > 0 && (
                <div><h5>Verificações</h5><ul>{preview.session.tests.map((test, index) => <li key={`${test.command}-${index}`}>{test.command}: {test.result} · {test.details}</li>)}</ul></div>
              )}
            </>
          )}
          {summary.notes.length > 0 && <ul>{summary.notes.map((note, index) => <li key={`${note}-${index}`}>{note}</li>)}</ul>}
        </details>
      )}
    </section>
  )
}

function SettingsPanel({
  records,
  notify,
  refresh,
}: {
  records: StudyRecord[]
  notify: (message: string) => void
  refresh: () => Promise<void>
}) {
  const [fileError, setFileError] = useState('')
  const [reportError, setReportError] = useState('')
  const [advancedError, setAdvancedError] = useState('')
  const [busy, setBusy] = useState(false)
  const [mode, setMode] = useState<'replace' | 'merge'>('merge')
  const [reportPreview, setReportPreview] = useState<StudyReportPreview>()
  const [reportApproved, setReportApproved] = useState(false)
  const [reportConfirmIds, setReportConfirmIds] = useState<string[]>([])
  const [reportRegistered, setReportRegistered] = useState(false)
  const [reportFile, setReportFile] = useState<File>()
  const [isDragging, setIsDragging] = useState(false)
  const [completionConflicts, setCompletionConflicts] = useState<CompletionConflict[]>()
  const [completionConflictError, setCompletionConflictError] = useState('')
  const [repairPreview, setRepairPreview] = useState<CompletionRepairPreview>()
  const [repairApproved, setRepairApproved] = useState(false)
  const [migrationPreview, setMigrationPreview] = useState<ReturnType<typeof simulateProgressMigration>>()
  const [backupPreview, setBackupPreview] = useState<BackupImportPreview>()
  const [pendingBackup, setPendingBackup] = useState<BackupFile>()
  const [confirmationText, setConfirmationText] = useState('')
  const [safetyBackupReady, setSafetyBackupReady] = useState(false)
  const [settings, setSettings] = useState<AppSettings>()
  const backupFileRef = useRef<HTMLInputElement>(null)
  const sessionFileRef = useRef<HTMLInputElement>(null)
  const sessionTextRef = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    let active = true
    loadSettings()
      .then((value) => { if (active) setSettings(value) })
      .catch(() => {
        if (active) setFileError('Não foi possível carregar as configurações de revisão para o backup.')
      })
    return () => { active = false }
  }, [])

  useEffect(() => {
    let active = true
    listCompletionRepairs()
      .then((value) => {
        if (!active) return
        setCompletionConflicts(value)
        setCompletionConflictError('')
      })
      .catch((error: unknown) => {
        if (!active) return
        setCompletionConflicts(undefined)
        setCompletionConflictError(error instanceof Error ? error.message : 'Falha ao carregar as divergências.')
      })
    return () => { active = false }
  }, [records])

  async function retryCompletionConflicts() {
    setCompletionConflicts(undefined)
    setCompletionConflictError('')
    try {
      setCompletionConflicts(await listCompletionRepairs())
    } catch (error) {
      setCompletionConflictError(error instanceof Error ? error.message : 'Falha ao carregar as divergências.')
    }
  }

  function resetReportPreview() {
    setReportPreview(undefined)
    setReportApproved(false)
    setReportConfirmIds([])
    setReportRegistered(false)
    setReportError('')
  }

  function startNewReport() {
    setReportFile(undefined)
    if (sessionFileRef.current) sessionFileRef.current.value = ''
    if (sessionTextRef.current) sessionTextRef.current.value = ''
    resetReportPreview()
  }

  function selectReportFile(file?: File) {
    setReportFile(file)
    if (sessionTextRef.current) sessionTextRef.current.value = ''
    resetReportPreview()
  }

  function resetBackupPreview() {
    setBackupPreview(undefined)
    setPendingBackup(undefined)
    setConfirmationText('')
    setSafetyBackupReady(false)
  }

  async function downloadBackup() {
    setFileError('')
    try {
      const backup = await exportData()
      downloadBackupFile(backup)
      notify(backup.records.length === 0
        ? 'Download iniciado, mas este backup não contém registros nesta origem. Confira se está no navegador e endereço onde estudou.'
        : 'Download do backup iniciado. Confira os downloads do navegador.')
    } catch (error) {
      setFileError(error instanceof Error ? error.message : 'Não foi possível iniciar o download do backup.')
    }
  }

  async function prepareBackupImport(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const file = backupFileRef.current?.files?.[0]
    if (!file) {
      setFileError('Selecione um arquivo JSON para importar.')
      return
    }
    setBusy(true)
    setFileError('')
    resetBackupPreview()
    try {
      const backup = parseBackupJson(await file.text())
      setPendingBackup(backup)
      setBackupPreview(previewBackupImport(backup, records, mode, settings))
    } catch (error) {
      setFileError(error instanceof Error ? error.message : 'Não foi possível validar este arquivo.')
    } finally {
      setBusy(false)
    }
  }

  async function downloadSafetyBackup() {
    setFileError('')
    try {
      const backup = await exportData()
      if (backup.records.length === 0) {
        throw new Error('Não há registros para incluir no backup de segurança desta origem.')
      }
      downloadBackupFile(backup)
      setSafetyBackupReady(true)
      notify('Backup de segurança baixado. Confira o arquivo nos downloads antes de continuar.')
    } catch (error) {
      setFileError(error instanceof Error ? error.message : 'Não foi possível baixar o backup de segurança.')
    }
  }

  async function confirmBackupImport() {
    if (!pendingBackup || !backupPreview || backupPreview.blocked) return
    if (mode === 'replace') {
      if (records.length > 0 && !safetyBackupReady) {
        setFileError('Baixe o backup de segurança desta origem antes de substituir os registros.')
        return
      }
      if (confirmationText.trim().toLocaleUpperCase('pt-BR') !== 'SUBSTITUIR') {
        setFileError('Digite SUBSTITUIR para confirmar a substituição dos dados locais.')
        return
      }
    }
    setBusy(true)
    setFileError('')
    try {
      const result = await importData(pendingBackup, mode)
      try {
        await refresh()
      } catch (error) {
        setFileError(error instanceof Error
          ? `A importação foi concluída, mas não foi possível atualizar a tela: ${error.message}`
          : 'A importação foi concluída, mas não foi possível atualizar a tela.')
        return
      }
      notify(mode === 'replace'
        ? `${result.imported} registros restaurados; ${records.length} registro(s) anterior(es) substituído(s).`
        : `${result.imported} registros gravados (novos ou mais recentes); ${result.ignored} ignorados (versão local igual ou mais recente, ou conflito de etapa/tópico).`)
      resetBackupPreview()
      if (backupFileRef.current) backupFileRef.current.value = ''
    } catch (error) {
      setFileError(error instanceof Error ? error.message : 'Não foi possível importar este arquivo.')
    } finally {
      setBusy(false)
    }
  }

  async function analyzeStudyReport(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault()
    const file = reportFile ?? sessionFileRef.current?.files?.[0]
    const text = sessionTextRef.current?.value
    let fileText = ''
    if (text?.trim()) {
      if (new TextEncoder().encode(text).byteLength > studyReportLimits.maxBytes) {
        resetReportPreview()
        setReportError('O relatório excede o limite máximo de 64 KB.')
        return
      }
      fileText = text.trim()
    } else if (file) {
      if (file.size > studyReportLimits.maxBytes) {
        resetReportPreview()
        setReportError('O relatório excede o limite máximo de 64 KB.')
        return
      }
      try {
        fileText = await file.text()
      } catch {
        setReportError('Não foi possível abrir o arquivo. Tente selecioná-lo novamente.')
        return
      }
    } else {
      setReportError('Selecione um relatório ou cole o conteúdo para continuar.')
      return
    }
    setBusy(true)
    resetReportPreview()
    try {
      const parsed: unknown = JSON.parse(fileText)
      if (parsed && typeof parsed === 'object' && 'schema_version' in parsed && parsed.schema_version === 3) {
        const report = parseStudyReportJson(fileText, { allowFreeStudies: true })
        const operation = await previewStudyReport(report, { allowFreeStudies: true })
        setReportPreview({ kind: 'gemini', report, operation })
        return
      }
      if (parsed && typeof parsed === 'object' && 'schema_version' in parsed && parsed.schema_version === 2) {
        setReportPreview({ kind: 'topics', session: parseTopicStudySessionJson(fileText) })
      } else {
        setReportPreview({ kind: 'roadmap', session: parseStudySessionJson(fileText) })
      }
      setReportApproved(false)
    } catch (error) {
      setReportError(error instanceof Error
        ? error.message
        : 'Não foi possível validar o relatório. Confira se o arquivo está completo e em um formato compatível.')
    } finally {
      setBusy(false)
    }
  }

  async function registerStudyReport() {
    if (!reportPreview || !reportApproved) return
    setBusy(true)
    setReportError('')
    try {
      let successMessage = 'Seus estudos foram registrados.'
      if (reportPreview.kind === 'gemini') {
        const result = await importStudyReport(reportPreview.report, {
          approvedByUser: true,
          previewToken: reportPreview.operation.token,
          confirmCompletion: reportConfirmIds,
          allowFreeStudies: true,
        })
        successMessage = result.outcome === 'ja_importado'
          ? `O relatório ${result.reportId ?? ''} já estava registrado; nenhuma duplicata foi gravada.`
          : `Relatório ${result.reportId ?? ''} registrado; ${result.confirmations.length} conclusão(ões) confirmada(s).`
      } else if (reportPreview.kind === 'topics') {
        await importTopicStudySession(reportPreview.session, true)
      } else {
        await importStudySession(reportPreview.session)
      }
      setReportRegistered(true)
      setReportApproved(false)
      setReportConfirmIds([])
      if (sessionFileRef.current) sessionFileRef.current.value = ''
      if (sessionTextRef.current) sessionTextRef.current.value = ''
      setReportFile(undefined)
      try {
        await refresh()
      } catch {
        setReportError('Os estudos foram registrados, mas não foi possível atualizar a tela. Recarregue a página para confirmar o progresso.')
        return
      }
      notify(successMessage)
    } catch (error) {
      setReportError(error instanceof Error ? error.message : 'Não foi possível registrar os estudos.')
    } finally {
      setBusy(false)
    }
  }

  async function prepareRepair(conflict: CompletionConflict, decision: CompletionRepairDecision) {
    setBusy(true)
    setAdvancedError('')
    setRepairPreview(undefined)
    setRepairApproved(false)
    try {
      setRepairPreview(await previewCompletionRepair(conflict, decision))
    } catch (error) {
      setAdvancedError(error instanceof Error ? error.message : 'Não foi possível preparar o reparo.')
    } finally {
      setBusy(false)
    }
  }

  async function approveRepair() {
    if (!repairPreview || !repairApproved) return
    setBusy(true)
    setAdvancedError('')
    try {
      await applyCompletionRepair(repairPreview.conflict, repairPreview.decision, {
        approvedByUser: true,
        previewToken: repairPreview.token,
      })
      await refresh()
      setRepairPreview(undefined)
      setRepairApproved(false)
      notify('Decisão de reparo registrada; o conflito foi retirado das pendências.')
    } catch (error) {
      setAdvancedError(error instanceof Error ? error.message : 'Não foi possível aplicar o reparo.')
    } finally {
      setBusy(false)
    }
  }

  function previewLegacyMigration() {
    setMigrationPreview(simulateProgressMigration(records))
  }

  function downloadStudyContext() {
    setAdvancedError('')
    try {
      const context = formatStudyContext(records, window.location.origin)
      downloadTextFile(context, 'CONTEXTO-ATUAL.md', 'text/markdown;charset=utf-8')
      notify('Resumo de continuidade gerado. Ele contém dados pessoais; compartilhe apenas se desejar.')
    } catch (error) {
      setAdvancedError(error instanceof Error ? error.message : 'Não foi possível gerar o resumo de continuidade.')
    }
  }

  const sessionRecords = records
    .filter(({ type, id, data }) => type === 'session' && id === `chat-session:${data.sessionId}`)
    .sort((left, right) => (right.data.date ?? right.updatedAt).localeCompare(left.data.date ?? left.updatedAt))
  const reportRecords = records
    .filter(({ id }) => id.startsWith('gemini-report:'))
    .sort((left, right) => (right.data.date ?? right.updatedAt).localeCompare(left.data.date ?? left.updatedAt))
  const validReportRecordIds = new Set(loadStoredReports(records).entries.keys())
  const confirmationRecords = records
    .filter(({ id }) => id.startsWith('topic-completion:'))
    .sort((left, right) => (right.data.confirmedAt ?? right.updatedAt).localeCompare(left.data.confirmedAt ?? left.updatedAt))

  return (
    <div className="settings-page">
      <section className="study-import-section" aria-labelledby="study-import-title">
        <div className="settings-section-heading">
          <h3 id="study-import-title">Registrar meus estudos</h3>
          <p>Envie o relatório gerado pelo Gemini ou ChatGPT para atualizar seu progresso.</p>
        </div>
        <form className="study-report-form" onSubmit={(event) => void analyzeStudyReport(event)}>
          <div
            className={`report-drop-zone${isDragging ? ' is-dragging' : ''}${reportFile ? ' has-file' : ''}`}
            onDragOver={(event: DragEvent<HTMLDivElement>) => { event.preventDefault(); setIsDragging(true) }}
            onDragLeave={(event: DragEvent<HTMLDivElement>) => { event.preventDefault(); setIsDragging(false) }}
            onDrop={(event: DragEvent<HTMLDivElement>) => {
              event.preventDefault()
              setIsDragging(false)
              selectReportFile(event.dataTransfer.files[0])
            }}
          >
            <input
              ref={sessionFileRef}
              className="sr-only"
              tabIndex={-1}
              type="file"
              accept="application/json,.json"
              aria-label="Selecionar relatório de estudos"
              onChange={(event) => selectReportFile(event.target.files?.[0])}
            />
            <p>{reportFile ? 'Arquivo selecionado' : 'Arraste seu relatório para cá'}</p>
            <button className="secondary-button" type="button" onClick={() => sessionFileRef.current?.click()}>
              Selecionar arquivo
            </button>
            <span className="report-file-name" aria-live="polite">
              {reportFile?.name ?? 'ou escolha um arquivo do seu dispositivo'}
            </span>
          </div>
          <details className="report-paste">
            <summary>Ou colar o relatório</summary>
            <label className="form-field" htmlFor="chat-session-text">
              <span>Conteúdo do relatório</span>
              <textarea
                ref={sessionTextRef}
                id="chat-session-text"
                name="chatSessionText"
                rows={4}
                disabled={busy}
                onChange={resetReportPreview}
              />
            </label>
          </details>
          <button className="primary-button report-analyze-button" type="submit" disabled={busy || reportRegistered}>
            {busy ? 'Analisando…' : 'Analisar relatório'}
          </button>
        </form>
        {reportError && <p className="form-error" role="alert">{reportError}</p>}
        {reportPreview && (
          <div className="report-preview">
            <ReportSummary preview={reportPreview} registered={reportRegistered} />
            {reportPreview.kind === 'gemini' && (
              <section className="report-v3-evidence" aria-label="Avaliação das evidências do Gemini">
                {!reportRegistered && <p>Nenhuma alteração foi gravada durante a análise.</p>}
                <p>
                  Relatório Gemini v3 · {reportPreview.report.report_id}{reportPreview.report.session?.duration_minutes !== undefined ? ` · ${reportPreview.report.session.duration_minutes} min` : ''}
                </p>
                {reportPreview.operation.outcome === 'ja_importado' && (
                  <p className="muted-note">Este relatório já está registrado; a confirmação não criará uma duplicata.</p>
                )}
                {reportPreview.operation.warnings.length > 0 && (
                  <ul className="backup-warnings">{reportPreview.operation.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
                )}
                {reportPreview.operation.evaluations.map((evaluation) => (
                  <div className="evidence-targets" key={evaluation.topicId}>
                    <strong>{findStudyTopic(evaluation.topicId)?.topic.title ?? evaluation.topicId}</strong>
                    <p>{evaluation.verdict} · nível {evaluation.level}{evaluation.provisionalLevel ? ' provisório' : ''}</p>
                    <ul>{evaluation.checklist.map((item) => (
                      <li key={item.id}><span>{item.met ? '✓' : '○'} {item.label}</span><small>{item.detail}</small></li>
                    ))}</ul>
                    {evaluation.eligibleForConfirmation && reportPreview.operation.outcome === 'aplicar' && (
                      <label className="approval-check">
                        <input
                          type="checkbox"
                          checked={reportConfirmIds.includes(evaluation.topicId)}
                          onChange={(event) => setReportConfirmIds((current) => event.target.checked
                            ? [...current, evaluation.topicId]
                            : current.filter((id) => id !== evaluation.topicId))}
                        />
                        Confirmar explicitamente a conclusão deste tópico.
                      </label>
                    )}
                  </div>
                ))}
                {reportPreview.operation.conflicts.length > 0 && (
                  <ul className="backup-warnings">
                    {reportPreview.operation.conflicts.map((conflict) => (
                      <li key={`${conflict.kind}:${conflict.topicId}:${conflict.confirmationIds.join(',')}`}>
                        Divergência de conclusão em {findStudyTopic(conflict.topicId)?.topic.title ?? conflict.topicId}; nenhum reparo automático foi feito.
                      </li>
                    ))}
                  </ul>
                )}
                {reportConfirmIds.length > 0 && (
                  <p className="form-error">As conclusões selecionadas serão gravadas como registros imutáveis.</p>
                )}
              </section>
            )}
            {reportRegistered
              ? <button className="text-button" type="button" onClick={startNewReport}>Analisar outro relatório</button>
              : <>
                <label className="approval-check report-approval">
                  <input type="checkbox" checked={reportApproved} onChange={(event) => setReportApproved(event.target.checked)} />
                  Revisei a prévia e aprovo registrar estes estudos e o progresso proposto.
                </label>
                <div className="report-preview-actions">
                  <button
                    className="primary-button"
                    type="button"
                    disabled={busy || !reportApproved}
                    onClick={() => void registerStudyReport()}
                  >
                    {busy ? 'Registrando…' : 'Registrar estudos'}
                  </button>
                  <button className="text-button" type="button" disabled={busy} onClick={resetReportPreview}>Cancelar</button>
                </div>
              </>}
          </div>
        )}
      </section>

      <details className="settings-collapsible">
        <summary>
          <span><strong>Backup e restauração</strong><small>Salvar uma cópia ou recuperar seus dados</small></span>
          <span className="settings-chevron" aria-hidden="true" />
        </summary>
        <div className="settings-collapsible-content">
          <p className="settings-description">{records.length} registro(s) salvo(s) neste navegador serão incluídos no próximo backup.</p>
          {records.length === 0 && <p className="muted-note" role="status">Nenhum estudo foi registrado neste navegador ainda.</p>}
          <button className="secondary-button" type="button" onClick={() => void downloadBackup()}>Exportar backup</button>
      <form className="import-form" onSubmit={(event) => void prepareBackupImport(event)}>
        <label className="form-field" htmlFor="backup-file">
          <span>Arquivo de backup JSON</span>
          <input ref={backupFileRef} id="backup-file" name="backupFile" type="file" accept="application/json,.json" required onChange={resetBackupPreview} />
        </label>
        <label className="form-field" htmlFor="backup-mode">
          <span>Modo de importação</span>
          <select id="backup-mode" name="backupMode" value={mode} onChange={(event) => { setMode(event.target.value as 'replace' | 'merge'); resetBackupPreview() }}>
            <option value="merge">Mesclar (a versão mais recente de cada registro prevalece)</option>
            <option value="replace">Substituir todos os dados locais</option>
          </select>
        </label>
        <button className="secondary-button" type="submit" disabled={busy}>{busy ? 'Validando…' : 'Validar e ver prévia'}</button>
      </form>
      {backupPreview && pendingBackup && (
        <section className="backup-preview" aria-labelledby="backup-preview-title">
          <div className="section-heading"><div><span className="eyebrow">Prévia · backup v{pendingBackup.version}</span><h3 id="backup-preview-title">Nada foi gravado ainda</h3></div></div>
          <ul className="backup-preview-counts">
            <li><strong>{backupPreview.incoming}</strong> registro(s) no arquivo</li>
            <li><strong>{backupPreview.imported}</strong> será(ão) gravado(s)</li>
            {backupPreview.mode === 'merge' && <li><strong>{backupPreview.updated}</strong> registro(s) local(is) substituído(s) por versão mais recente</li>}
            <li><strong>{backupPreview.ignored}</strong> ignorado(s) (versão local igual ou mais recente, registro v3 imutável, ou conflito de etapa/tópico)</li>
            <li><strong>{backupPreview.removed}</strong> registro(s) local(is) removido(s)</li>
            <li><strong>{backupPreview.existing}</strong> registro(s) nesta origem</li>
          </ul>
          {Object.keys(backupPreview.incomingByType).length > 0 && (
            <p className="muted-note">Tipos no arquivo: {Object.entries(backupPreview.incomingByType).map(([type, count]) => `${type}: ${count}`).join(' · ')}.</p>
          )}
          {backupPreview.settingsChanged && <p className="muted-note">As configurações de revisão do arquivo também serão aplicadas.</p>}
          {backupPreview.warnings.length > 0 && <ul className="backup-warnings">{backupPreview.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}
          {backupPreview.blocked
            ? <p className="form-error" role="alert">Importação bloqueada: o arquivo não contém registros e substituir apagaria o progresso local.</p>
            : <>
              {mode === 'replace' && records.length > 0 && (
                <div className="safety-backup">
                  <p>Antes de substituir, baixe uma cópia dos {records.length} registro(s) atuais.</p>
                  <button className="secondary-button" type="button" disabled={busy} onClick={() => void downloadSafetyBackup()}>
                    {safetyBackupReady ? 'Baixar backup de segurança novamente' : 'Baixar backup de segurança'}
                  </button>
                  {safetyBackupReady && <p className="muted-note" role="status">Backup de segurança baixado nesta sessão. Confira o arquivo antes de prosseguir.</p>}
                </div>
              )}
              {mode === 'replace' && (
                <label className="form-field" htmlFor="backup-confirmation">
                  <span>Digite SUBSTITUIR para confirmar a operação destrutiva</span>
                  <input id="backup-confirmation" name="backupConfirmation" type="text" autoComplete="off" value={confirmationText} onChange={(event) => setConfirmationText(event.target.value)} />
                </label>
              )}
              <div className="session-preview-actions">
                <button className="primary-button" type="button" disabled={busy || (mode === 'replace' && (records.length > 0 && !safetyBackupReady || confirmationText.trim().toLocaleUpperCase('pt-BR') !== 'SUBSTITUIR'))} onClick={() => void confirmBackupImport()}>
                  {busy ? 'Importando…' : mode === 'replace' ? 'Substituir dados locais' : 'Confirmar mesclagem'}
                </button>
                <button className="text-button" type="button" disabled={busy} onClick={resetBackupPreview}>Cancelar prévia</button>
              </div>
            </>}
        </section>
      )}
          {fileError && <p className="form-error" role="alert">{fileError}</p>}
        </div>
      </details>

      <details className="settings-collapsible">
        <summary>
          <span><strong>Integridade e histórico</strong><small>Diagnóstico, sessões e opções avançadas</small></span>
          <span className="settings-chevron" aria-hidden="true" />
        </summary>
        <div className="settings-collapsible-content">
          <section className="advanced-data-summary">
            <h4>Dados deste navegador</h4>
            <p>{records.length} registro(s) salvo(s) em {window.location.origin}.</p>
          </section>
          <section className="migration-audit" aria-labelledby="migration-audit-title">
            <div className="section-heading"><div><span className="eyebrow">Somente leitura</span><h3 id="migration-audit-title">Reconciliação do progresso antigo</h3></div></div>
            <p>Simula correspondências para registros antigos. Nenhum dado é alterado.</p>
            <button className="secondary-button" type="button" onClick={previewLegacyMigration}>Simular mapeamento</button>
            {migrationPreview && <div className="migration-preview" role="status">
              <strong>{migrationPreview.items.length} registro(s) inspecionado(s) · nenhuma gravação realizada</strong>
              {migrationPreview.items.length > 0 && <ul>{migrationPreview.items.map((item) => <li key={item.recordId}>
                <code>{item.oldId}</code> → {item.candidateTarget ?? 'sem destino automático'} · {item.decision} · status preservado: {item.status ?? 'ausente'}{item.completedAt ? ` · data original: ${item.completedAt}` : ''}
              </li>)}</ul>}
            </div>}
          </section>
          <section className="migration-audit" aria-labelledby="completion-conflicts-title">
            <div className="section-heading"><div><span className="eyebrow">Sincronização · reparo com aprovação</span><h3 id="completion-conflicts-title">Divergências de conclusão</h3></div><strong>{completionConflicts?.length ?? 0}</strong></div>
            {completionConflictError
              ? <div role="alert" className="form-error">
                <p>Não foi possível carregar as divergências: {completionConflictError}</p>
                <button className="secondary-button" type="button" disabled={busy} onClick={() => void retryCompletionConflicts()}>Tentar novamente</button>
              </div>
              : !completionConflicts
                ? <p className="muted-note" role="status">Carregando divergências de conclusão…</p>
                : completionConflicts.length === 0
                  ? <p className="muted-note">Nenhuma divergência entre confirmações e status atual nesta origem.</p>
                  : <ul className="backup-warnings">{completionConflicts.map((conflict) => (
                    <li key={`${conflict.kind}:${conflict.topicId}:${conflict.issue ?? ''}:${conflict.confirmationIds.join(',')}`}>
                      {conflict.kind === 'confirmado_sem_conclusao'
                        ? 'Confirmação existe, mas o tópico não está concluído'
                        : conflict.issue === 'topico_divergente'
                          ? 'O tópico aponta uma confirmação pertencente a outro tópico'
                          : conflict.issue === 'confirmacao_invalida'
                            ? 'O tópico aponta um registro de confirmação inválido'
                            : conflict.issue === 'registro_inconsistente'
                              ? 'O vínculo entre o registro do tópico e a confirmação é inconsistente'
                              : conflict.issue === 'confirmacao_desvinculada'
                                ? 'Há confirmação sem vínculo no registro de conclusão'
                                : 'O tópico aponta uma confirmação ainda não recebida'}:
                      {' '}{findStudyTopic(conflict.topicId)?.topic.title ?? conflict.topicId} · status atual: {conflict.currentStatus}. Nenhum reparo automático.
                      <span className="session-preview-actions">
                        {conflict.kind === 'confirmado_sem_conclusao' && <button className="secondary-button" type="button" disabled={busy} onClick={() => void prepareRepair(conflict, 'restaurar_conclusao')}>Restaurar conclusão</button>}
                        <button className="text-button" type="button" disabled={busy} onClick={() => void prepareRepair(conflict, 'manter_status_atual')}>Manter status atual</button>
                      </span>
                    </li>
                  ))}</ul>}
            {repairPreview && (
              <section className="session-import-preview" aria-label="Prévia do reparo">
                <p><strong>Prévia do reparo:</strong> {repairPreview.decision === 'restaurar_conclusao' ? 'restaurar conclusão' : 'manter status atual'}.</p>
                {repairPreview.warnings.map((warning) => <p className="muted-note" key={warning}>{warning}</p>)}
                <label className="approval-check"><input type="checkbox" checked={repairApproved} onChange={(event) => setRepairApproved(event.target.checked)} /> Li a prévia e aprovo esta decisão de reparo.</label>
                <button className="primary-button" type="button" disabled={!repairApproved || busy} onClick={() => void approveRepair()}>{busy ? 'Registrando…' : 'Confirmar reparo'}</button>
              </section>
            )}
          </section>
          <section className="migration-audit" aria-labelledby="v3-history-title">
            <div className="section-heading"><div><span className="eyebrow">Histórico persistido v3</span><h3 id="v3-history-title">Relatórios e confirmações</h3></div><strong>{validReportRecordIds.size} válido(s) / {reportRecords.length - validReportRecordIds.size} inválido(s) preservado(s) · {confirmationRecords.length} confirmação(ões)</strong></div>
            {reportRecords.length === 0 ? <p className="muted-note">Nenhum relatório v3 importado nesta origem.</p> : (
              <ol className="session-history">{reportRecords.map((record) => (
                <li key={record.id}>
                  <strong>{record.title}</strong>
                  {validReportRecordIds.has(record.id)
                    ? <span>{record.data.source} · {record.data.date} · {record.data.reportId}</span>
                    : <span className="form-error">Registro v3 inválido — preservado e não usado como evidência.</span>}
                </li>
              ))}</ol>
            )}
            {confirmationRecords.length > 0 && (
              <ul className="data-details">{confirmationRecords.map((record) => (
                <li key={record.id}>{findStudyTopic(record.data.topicId)?.topic.title ?? record.data.topicId} · confirmado em {record.data.confirmedAt} · veredito {record.data.verdict}</li>
              ))}</ul>
            )}
          </section>
          <section className="session-history-section">
            <div className="section-heading"><div><h3>Sessões registradas</h3></div><strong>{sessionRecords.length}</strong></div>
            {sessionRecords.length === 0
              ? <p className="muted-note">Nenhuma sessão registrada neste navegador.</p>
              : <ol className="session-history">
                {sessionRecords.map((session) => (
                  <li key={session.id}>
                    <strong>{session.title}</strong>
                    <span>{session.data.source} · {session.data.date}</span>
                    <details className="session-record-details">
                      <summary>Ver detalhes</summary>
                      {session.data.schemaVersion === '2' && (() => {
                        const updates = getTopicSessionHistoryDetails(session)
                        return updates
                          ? <ul>{updates.map(({ topicId, status }) => <li key={topicId}>{findStudyTopic(topicId)?.topic.title ?? 'Tópico'}: {status}</li>)}</ul>
                          : <span role="alert">Não foi possível exibir os detalhes desta sessão. O registro foi preservado.</span>
                      })()}
                      {session.data.schemaVersion !== '2' && (() => {
                        const details = getSessionHistoryDetails(session)
                        return details
                          ? <>
                            <span>Assuntos: {details.moduleIds.map((id) => learningRoadmap.find((module) => module.id === id)?.title ?? 'Módulo').join(', ')}</span>
                            <span>Exercícios registrados: {details.exerciseCount}</span>
                            <span>Commit: {details.git.commit_hash ?? 'não informado'} · Publicação: {details.git.push_status}</span>
                            {details.nextSteps.length > 0 && <span>Próximos passos: {details.nextSteps.join('; ')}</span>}
                          </>
                          : <span role="alert">Não foi possível exibir os detalhes desta sessão. O registro foi preservado.</span>
                      })()}
                    </details>
                  </li>
                ))}
              </ol>}
          </section>
          <div className="study-context-export">
            <button className="secondary-button" type="button" onClick={downloadStudyContext}>Baixar resumo de continuidade</button>
            <p className="muted-note">O arquivo contém o progresso e as notas deste navegador. Revise antes de compartilhar.</p>
          </div>
          {advancedError && <p className="form-error" role="alert">{advancedError}</p>}
        </div>
      </details>
    </div>
  )
}

export function StudyWorkspace({
  section,
  records,
  notify,
  refresh,
  selectedStageId,
  onOpenStage,
}: {
  section: WorkspaceSection
  records: StudyRecord[]
  notify: (message: string) => void
  refresh: () => Promise<void>
  selectedStageId?: string
  onOpenStage: (stageId: string, section?: WorkspaceSection) => void
}) {
  const [savingStageId, setSavingStageId] = useState<string>()
  const [roadmapViewOverride, setRoadmapViewOverride] = useState<{ selection?: string; view: 'catalog' | 'legacy' }>()
  const automaticRoadmapView: 'catalog' | 'legacy' = selectedStageId
    ? roadmapStages.some(({ id }) => id === selectedStageId) ? 'legacy' : 'catalog'
    : 'catalog'
  const roadmapView = roadmapViewOverride && roadmapViewOverride.selection === selectedStageId
    ? roadmapViewOverride.view
    : automaticRoadmapView
  const selectRoadmapView = (view: 'catalog' | 'legacy') => setRoadmapViewOverride({ selection: selectedStageId, view })

  const roadmapViewSwitch = section === 'roadmap' && (
    <div className="roadmap-view-switch" role="tablist" aria-label="Modo de visualização do roadmap">
      <button className={`view-switch-button${roadmapView === 'catalog' ? ' active' : ''}`} type="button" role="tab" aria-selected={roadmapView === 'catalog'} onClick={() => selectRoadmapView('catalog')}>Catálogo · 20 matérias</button>
      <button className={`view-switch-button${roadmapView === 'legacy' ? ' active' : ''}`} type="button" role="tab" aria-selected={roadmapView === 'legacy'} onClick={() => selectRoadmapView('legacy')}>Roteiro legado · teoria e revisão</button>
    </div>
  )


  if (section === 'livres') {
    const { reports } = loadStoredReports(records)
    const free = new Map<string, { title: string; content: string[]; subtopics: string[]; next: string; history: string[] }>()
    for (const report of reports) for (const study of report.studies) {
      if (findStudyTopic(study.topic_id)) continue
      const cur = free.get(study.topic_id) ?? { title: study.topic_id.replace(/^livre-/, '').replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase()), content: [], subtopics: [], next: '', history: [] }
      cur.content.push(...study.content_studied)
      cur.subtopics.push(...study.subtopics.map((x) => `${x.title} (${x.coverage})`))
      if (report.next_step?.topic_id === study.topic_id) cur.next = report.next_step.description
      cur.history.push(report.report_id)
      free.set(study.topic_id, cur)
    }
    const checkins = records.filter((r) => r.data.kind === 'free-checkin')
    return (
      <div className="workspace-stack"><section className="dashboard-panel">
        <div className="section-heading"><div><span className="eyebrow">Estudos Livres</span><h3>Tópicos livres</h3></div><strong>{free.size} tópico(s)</strong></div>
        {[...free.entries()].map(([id, t]) => (
          <article key={id} className="resource-card">
            <strong>{t.title}</strong>
            <span>Conteúdo: {t.content.join('; ')}</span>
            <span>Subtópicos: {t.subtopics.join(', ')}</span>
            {t.next && <span>Próximo passo: {t.next}</span>}
            <span>Histórico: {t.history.length} relatório(s) · {checkins.filter((c) => c.data.topicId === id).length} check-in(s)</span>
            <button className="small-button" type="button" onClick={() => void saveRecord({ id: `free-checkin:${id}:${Date.now()}`, type: 'session', title: `Check-in — ${t.title}`, data: { kind: 'free-checkin', topicId: id, at: new Date().toISOString() }, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }).then(refresh).then(() => notify('Check-in registrado.'))}>Registrar avanço</button>
          </article>
        ))}
        {free.size === 0 && <p className="muted-note">Nenhum tópico livre ainda. Importe um relatório com tópico fora do catálogo.</p>}
      </section></div>
    )
  }

  if (section === 'settings') {
    return <SettingsPanel records={records} notify={notify} refresh={refresh} />
  }

  if (section === 'materials') {
    const catalogMaterials = listOfficialTopicEntries().filter(({ topic }) => topic.material)
    return (
      <div className="workspace-stack">
        <section className="dashboard-panel">
          <div className="section-heading"><div><span className="eyebrow">Biblioteca da trilha</span><h3>Materiais de estudo</h3></div></div>
          <p className="muted-note">Links externos organizados por módulo e etapa. Aulas, exercícios e correções acontecem nas conversas de estudo.</p>
          {learningRoadmap.map((module) => (
            <section className="materials-module" key={module.id} aria-labelledby={`materials-${module.id}`}>
              <div className="section-heading"><div><span className="eyebrow">Módulo</span><h3 id={`materials-${module.id}`}>{module.title}</h3></div></div>
              <div className="resource-list">
                {getModuleMaterials(module).map(({ resource, stages }, index) => (
                  <article className={`resource-card resource-${index === 0 ? 'pt' : index === 1 ? 'en' : 'documentation'}`} key={resource.url}>
                    <span className="resource-language">{index === 0 ? '🇧🇷 Português' : index === 1 ? '🇺🇸 English' : 'Documentação'}</span>
                    <strong>{resource.title}</strong>
                    <span>{resource.author}</span>
                    <span>Etapas: {stages.join(', ')}</span>
                    <a className="small-button resource-open-button" href={resource.url} target="_blank" rel="noopener noreferrer">Abrir recurso</a>
                  </article>
                ))}
              </div>
            </section>
          ))}
          <section className="materials-module" aria-labelledby="materials-catalog-title">
            <div className="section-heading"><div><span className="eyebrow">Catálogo hierárquico · ordem oficial</span><h3 id="materials-catalog-title">Materiais por tópico</h3></div><strong>{catalogMaterials.length} link(s)</strong></div>
            <p className="muted-note">Cada link abaixo está associado ao tópico e à matéria correspondente no roadmap, na ordem oficial das 20 matérias. Tópicos suplementares e DSA aparecem ao final.</p>
            {catalogMaterials.length > 0
              ? <div className="resource-list">
                {catalogMaterials.map(({ areaTitle, subjectTitle, track, topic }) => (
                  <article className="resource-card resource-documentation" key={topic.id}>
                    <span className="resource-language">{track === 'principal' ? `${areaTitle} · ${subjectTitle}` : `${areaTitle} · ${subjectTitle}${track === 'paralela' ? ' · trilha paralela' : ' · fora do progresso principal'}`}</span>
                    <strong>{topic.title}</strong>
                    <span>{topic.material!.title} — {topic.material!.author}</span>
                    <a className="small-button resource-open-button" href={topic.material!.url} target="_blank" rel="noopener noreferrer">Abrir material</a>
                    <button className="text-button" type="button" onClick={() => onOpenStage(topic.id, 'roadmap')}>Ver tópico no roadmap</button>
                  </article>
                ))}
              </div>
              : <p className="muted-note">Nenhum link de catálogo cadastrado.</p>}
          </section>
        </section>
      </div>
    )
  }

  if (section === 'roadmap' && roadmapView === 'catalog') {
    return (
      <div className="workspace-stack">
        {roadmapViewSwitch}
        <StudyCatalogWorkspace records={records} notify={notify} refresh={refresh} selectedTopicId={selectedStageId} onOpenTopic={(topicId) => onOpenStage(topicId, 'roadmap')} />
      </div>
    )
  }

  const suggested = getRecommendedRoadmapStage(learningRoadmap, records)
  const selected = learningRoadmap
    .map((module) => ({ module, stage: module.stages.find(({ id }) => id === selectedStageId) }))
    .find(({ stage }) => stage)
    ?? learningRoadmap.map((module) => ({ module, stage: module.stages.find(({ id }) => id === suggested?.id) })).find(({ stage }) => stage)
    ?? { module: learningRoadmap[0], stage: learningRoadmap[0].stages[0] }

  async function updateStatus(stage: RoadmapStage, status: RoadmapStatus) {
    setSavingStageId(stage.id)
    try {
      await saveRoadmapStageStatus(stage, status)
    } catch (error) {
      notify(error instanceof Error ? `Não foi possível salvar o progresso: ${error.message}` : 'Não foi possível salvar o progresso.')
      setSavingStageId(undefined)
      return
    }
    try {
      await refresh()
    } catch (error) {
      notify(error instanceof Error ? `O progresso foi salvo, mas a tela não foi atualizada: ${error.message}` : 'O progresso foi salvo, mas a tela não foi atualizada.')
      setSavingStageId(undefined)
      return
    }
    notify(`Progresso salvo: ${stage.title} — ${status}.`)
    setSavingStageId(undefined)
  }

  async function reviewStage(record: StudyRecord) {
    if (!record.data.stageId) {
      notify('Não foi possível registrar a revisão: o registro da etapa não tem identificador de etapa.')
      return
    }
    try {
      /* Gravação ao vivo: lê o registro corrente do banco dentro da transação e
         aplica a revisão sobre ele, evitando perder atualizações de outras abas
         ou gravar um snapshot React desatualizado (mesmo padrão de saveCatalogTopicStatus). */
      await saveReviewedStage(record.data.stageId)
    } catch (error) {
      notify(error instanceof Error ? `Não foi possível registrar a revisão: ${error.message}` : 'Não foi possível registrar a revisão.')
      return
    }
    try {
      await refresh()
    } catch (error) {
      notify(error instanceof Error ? `A revisão foi registrada, mas a tela não foi atualizada: ${error.message}` : 'A revisão foi registrada, mas a tela não foi atualizada.')
      return
    }
    notify(`Revisão registrada: ${record.title}.`)
  }

  if (section === 'projects') {
    const projectModule = learningRoadmap.find(({ id }) => id === 'ai-personal-cfo')!
    const exerciseTopics = listOfficialTopicEntries().filter(({ topic }) => topic.exercise)
    return (
      <div className="workspace-stack">
        <section className="dashboard-panel project-intro">
          <span className="eyebrow">AI Personal CFO</span>
          <h3>Marcos práticos do projeto</h3>
          <p>{projectModule.summary}</p>
          <p>Use cada marco para aplicar a trilha ao produto financeiro; o progresso aqui é compartilhado com o roadmap.</p>
        </section>
        <div className="project-milestones">
          {projectModule.stages.map((stage, index) => {
            const record = getRoadmapStageRecord(records, stage.id)
            const status = roadmapStatuses.find((item) => item === record?.data.status) ?? 'Não iniciado'
            return (
              <article className="dashboard-panel project-milestone" key={stage.id}>
                <div className="section-heading"><div><span className="eyebrow">Marco {index + 1}</span><h3>{stage.title}</h3></div><span className={`status-badge status-${statusClass(status)}`}>{status}</span></div>
                <p>{stage.activity}</p>
                <StatusButtons value={status} label={`Progresso de ${stage.title}`} disabled={!!savingStageId} onChange={(next) => void updateStatus(stage, next)} />
                <button className="text-button" type="button" onClick={() => onOpenStage(stage.id, 'roadmap')}>Ver teoria e materiais</button>
              </article>
            )
          })}
        </div>
        <section className="dashboard-panel" aria-labelledby="catalog-exercises-title">
          <div className="section-heading"><div><span className="eyebrow">Programação / exercícios</span><h3 id="catalog-exercises-title">Exercícios do catálogo</h3></div><strong>{exerciseTopics.length} tópico(s)</strong></div>
          <p className="muted-note">Exercícios definidos nos tópicos, na ordem oficial das matérias. Tópicos suplementares e DSA aparecem ao final. Registrar a conclusão do tópico continua sendo uma decisão sua.</p>
          {exerciseTopics.length > 0
            ? <div className="resource-list">
              {exerciseTopics.map(({ areaTitle, subjectTitle, track, topic }) => (
                <article className="resource-card resource-documentation" key={topic.id}>
                  <span className="resource-language">{track === 'principal' ? `${areaTitle} · ${subjectTitle}` : `${areaTitle} · ${subjectTitle}${track === 'paralela' ? ' · trilha paralela' : ' · fora do progresso principal'}`}</span>
                  <strong>{topic.title}</strong>
                  <span>{topic.exercise}</span>
                  <button className="text-button" type="button" onClick={() => onOpenStage(topic.id, 'roadmap')}>Abrir tópico e registrar progresso</button>
                </article>
              ))}
            </div>
            : <p className="muted-note">Nenhum exercício detalhado no catálogo atual.</p>}
        </section>
      </div>
    )
  }

  return (
    <div className="workspace-stack">
      {roadmapViewSwitch}
      <div className="roadmap-workspace">
        <section className="dashboard-panel module-browser" aria-label="Módulos do roadmap">
          <div className="section-heading"><div><span className="eyebrow">Trilha de aprendizagem</span><h3>{learningRoadmap.length} módulos · {roadmapStages.length} etapas</h3></div></div>
          {learningRoadmap.map((module) => {
            const isSelected = module.id === selected.module.id
            return (
              <details className="module-browser-item" key={module.id} open={isSelected}>
                <summary>
                  <span>{module.title}</span>
                  <small>{module.stages.filter((stage) => getRoadmapStageRecord(records, stage.id)?.data.status === 'Concluído').length}/{module.stages.length}</small>
                </summary>
                <div className="module-stage-options">
                  {module.stages.map((stage, index) => {
                    const status = roadmapStatuses.find((item) => item === getRoadmapStageRecord(records, stage.id)?.data.status) ?? 'Não iniciado'
                    return (
                      <button className={`module-stage-option${stage.id === selected.stage?.id ? ' active' : ''}`} type="button" key={stage.id} onClick={() => onOpenStage(stage.id, 'roadmap')}>
                        <span className={`stage-status-dot status-${statusClass(status)}`}>{status === 'Concluído' ? '✓' : index + 1}</span>
                        <span>{stage.title}</span>
                        <small>{status}</small>
                      </button>
                    )
                  })}
                </div>
              </details>
            )
          })}
        </section>
        {selected.stage && (
          <StageDetail
            stage={selected.stage}
            module={selected.module}
            record={getRoadmapStageRecord(records, selected.stage.id)}
            onStatus={(stage, status) => void updateStatus(stage, status)}
            onReview={(record) => void reviewStage(record)}
            isSaving={!!savingStageId}
          />
        )}
      </div>
    </div>
  )
}
