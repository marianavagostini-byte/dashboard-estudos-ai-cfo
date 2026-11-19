import { useMemo, useState } from 'react'
import type { StudyRecord } from './studyData'
import { getCatalogStatusHistory, getCatalogTopicRecord, getCompletionHistory } from './studyData'
import { studyCatalog, topicStatuses, type StudyTopic, type TopicStatus } from './studyCatalog'
import {
  calculateCatalogProgress,
  calculateCurriculumProgress,
  calculateParallelProgress,
  filterCatalogTopics,
  getCatalogTopicStatus,
  getCatalogTotals,
  getNextRecommendedTopic,
  listCatalogTopics,
  listOfficialTopicGroups,
  type CatalogTrack,
} from './catalogProgress'
import { saveCatalogTopicStatus } from './studyDatabase'
import { evaluateTopicEvidence } from './learningEvidence'
import { loadStoredReports } from './studyReportStore'
import { previewTopicCompletion, confirmTopicCompletion } from './studyReportDatabase'
import type { OperationPlan } from './studyReportStore'

function statusClass(status: string) {
  return status.toLocaleLowerCase('pt-BR').replaceAll(' ', '-')
}

function formatTimestamp(value: string) {
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleString('pt-BR')
}

function trackLabel(track: CatalogTrack) {
  if (track === 'suplementar') return 'Fora do progresso principal'
  if (track === 'paralela') return 'Trilha paralela'
  return undefined
}

function notStartedStatus(topic: StudyTopic, records: StudyRecord[]): TopicStatus {
  return (topic.prerequisites ?? []).every((id) => getCatalogTopicStatus(id, records) === 'Concluído')
    ? 'Disponível'
    : 'Bloqueado'
}

function getStatusOptions(topic: StudyTopic, records: StudyRecord[]): TopicStatus[] {
  const prerequisitesMet = notStartedStatus(topic, records) === 'Disponível'
  if (!prerequisitesMet) return ['Bloqueado'] // C1: pré-requisitos pendentes impedem iniciar/concluir
  return ['Disponível', 'Em andamento', 'Concluído']
}

export function StudyCatalogWorkspace({
  records,
  notify,
  refresh,
  selectedTopicId,
  onOpenTopic,
}: {
  records: StudyRecord[]
  notify: (message: string) => void
  refresh: () => Promise<void>
  selectedTopicId?: string
  onOpenTopic: (topicId: string) => void
}) {
  const [query, setQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState<TopicStatus | 'Todos'>('Todos')
  const [phaseFilter, setPhaseFilter] = useState('Todas')
  const [expandedGroups, setExpandedGroups] = useState<string[]>(['area.javascript'])
  const [expandedSubjects, setExpandedSubjects] = useState<string[]>([])
  const [savingTopicId, setSavingTopicId] = useState<string>()
  const [completionPreview, setCompletionPreview] = useState<OperationPlan>()
  const [completionApproved, setCompletionApproved] = useState(false)
  const [completionBusy, setCompletionBusy] = useState(false)

  const allTopics = useMemo(() => listCatalogTopics(), [])
  const groups = useMemo(() => listOfficialTopicGroups(), [])
  const totals = useMemo(() => getCatalogTotals(), [])
  const visibleTopics = useMemo(() => filterCatalogTopics(allTopics, records, {
    query,
    status: statusFilter,
    phaseId: phaseFilter === 'Todas' ? undefined : phaseFilter,
  }), [allTopics, records, query, statusFilter, phaseFilter])
  const visibleIds = useMemo(() => new Set(visibleTopics.map(({ topic }) => topic.id)), [visibleTopics])
  const progress = calculateCatalogProgress(records, { curriculumOnly: true })
  const parallelProgress = calculateParallelProgress(records)
  const areas = useMemo(() => calculateCurriculumProgress(records), [records])
  const nextTopic = useMemo(() => getNextRecommendedTopic(records, { curriculumOnly: true }), [records])
  const selected = selectedTopicId
    ? allTopics.find(({ topic }) => topic.id === selectedTopicId)
    : undefined
  const selectedStatus = selected ? getCatalogTopicStatus(selected.topic.id, records) : undefined
  const selectedRecord = selected ? getCatalogTopicRecord(records, selected.topic.id) : undefined
  const selectedEvidence = useMemo(() => {
    if (!selected) return undefined
    const stored = loadStoredReports(records)
    return evaluateTopicEvidence({
      topicId: selected.topic.id,
      reports: stored.reports,
      currentStatus: getCatalogTopicStatus(selected.topic.id, records),
      statusOf: (topicId) => getCatalogTopicStatus(topicId, records),
    })
  }, [selected, records])
  const missingPrerequisites = selected
    ? (selected.topic.prerequisites ?? []).filter((id) => getCatalogTopicStatus(id, records) !== 'Concluído')
    : []
  const searchActive = !!query.trim() || statusFilter !== 'Todos' || phaseFilter !== 'Todas'
  const allGroupIds = groups.map(({ id }) => id)
  const allSubjectIds = groups.flatMap(({ subjects }) => subjects.map(({ id }) => id))

  function toggleItem(current: string[], id: string, open: boolean, setter: (ids: string[]) => void) {
    setter(open ? [...new Set([...current, id])] : current.filter((item) => item !== id))
  }

  async function updateStatus(topicId: string, status: TopicStatus) {
    const entry = allTopics.find(({ topic }) => topic.id === topicId)
    if (!entry) return
    const existingStatus = getCatalogTopicStatus(topicId, records)
    let approvedReclassification = false
    if (status === 'Concluído' && existingStatus !== 'Concluído') {
      const approvedManualCompletion = window.confirm(
        `Conclusão manual de "${entry.topic.title}" é separada das evidências v3 e não cria evidências. Confirma a conclusão manual?`,
      )
      if (!approvedManualCompletion) {
        notify('Conclusão manual cancelada.')
        return
      }
    }
    if (existingStatus === 'Concluído' && status !== 'Concluído') {
      approvedReclassification = window.confirm(
        `Você está rebaixando "${entry.topic.title}" de Concluído para ${status}. Confirma essa alteração manual?`,
      )
      if (!approvedReclassification) {
        notify('Rebaixamento cancelado; o status concluído foi preservado.')
        return
      }
    }
    setSavingTopicId(topicId)
    try {
      await saveCatalogTopicStatus({
        id: entry.topic.id,
        title: entry.topic.title,
        phaseId: entry.phaseId,
        subjectId: entry.subjectId,
      }, status, undefined, undefined, approvedReclassification)
      await refresh()
      notify(`Progresso salvo: ${entry.topic.title} — ${status}.`)
    } catch (error) {
      notify(error instanceof Error ? `Não foi possível salvar o progresso: ${error.message}` : 'Não foi possível salvar o progresso.')
    } finally {
      setSavingTopicId(undefined)
    }
  }

  async function previewCompletion(topicId: string) {
    setCompletionBusy(true)
    setCompletionPreview(undefined)
    setCompletionApproved(false)
    try {
      setCompletionPreview(await previewTopicCompletion([topicId]))
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Não foi possível revisar a conclusão.')
    } finally {
      setCompletionBusy(false)
    }
  }

  async function approveCompletion(topicId: string) {
    if (!completionPreview || !completionApproved) return
    setCompletionBusy(true)
    try {
      const result = await confirmTopicCompletion([topicId], {
        approvedByUser: true,
        previewToken: completionPreview.token,
      })
      await refresh()
      setCompletionPreview(undefined)
      setCompletionApproved(false)
      notify(result.confirmations.length
        ? 'Conclusão confirmada e registrada; o status foi atualizado.'
        : 'Nenhuma conclusão foi gravada.')
    } catch (error) {
      notify(error instanceof Error ? error.message : 'Não foi possível confirmar a conclusão.')
    } finally {
      setCompletionBusy(false)
    }
  }

  return (
    <div className="catalog-workspace">
      <section className="dashboard-panel catalog-progress" aria-label="Progresso do catálogo">
        <div className="section-heading">
          <div><span className="eyebrow">Trilha principal · 20 matérias</span><h3>{progress.percent}% concluído</h3></div>
          <strong>{progress.completed} de {progress.total} tópicos</strong>
        </div>
        <div className="progress-track main-progress-track" role="progressbar" aria-label="Progresso da trilha principal" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress.percent}>
          <span style={{ width: `${progress.percent}%` }} />
        </div>
        <div className="catalog-progress-meta">
          <ul className="catalog-compact-totals" aria-label="Totais do catálogo">
            <li title="Tópicos da trilha principal que entram no percentual"><strong>{totals.principal}</strong><span>Principais</span></li>
            <li title="Tópicos suplementares visíveis fora do percentual principal"><strong>{totals.suplementar}</strong><span>Suplementares</span></li>
            <li title="Trilha paralela DSA + LeetCode"><strong>{totals.paralela}</strong><span>DSA</span></li>
            <li title="Total de tópicos cadastrados"><strong>{totals.catalogo}</strong><span>Catálogo</span></li>
          </ul>
          <span>{parallelProgress.completed}/{parallelProgress.total} em DSA + LeetCode (trilha paralela)</span>
          {nextTopic && <button className="topic-link" type="button" onClick={() => onOpenTopic(nextTopic.topic.id)}>Recomendado: {nextTopic.topic.title} →</button>}
        </div>
        <ul className="status-legend catalog-status-legend" aria-label="Legenda de status">
          <li><span className="legend-swatch state-idle" aria-hidden="true" />Bloqueado/Disponível</li>
          <li><span className="legend-swatch state-progress" aria-hidden="true" />Em andamento</li>
          <li><span className="legend-swatch state-done" aria-hidden="true" />Concluído</li>
        </ul>
      </section>

      <div className="catalog-tools">
        <label className="catalog-search">
          <span>Buscar matéria, tópico ou subtópico</span>
          <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Ex.: FastAPI, joins, BFS" />
        </label>
        <label className="catalog-filter">
          <span>Filtrar por fase do catálogo</span>
          <select value={phaseFilter} onChange={(event) => setPhaseFilter(event.target.value)}>
            <option value="Todas">Todas as fases</option>
            {studyCatalog.map((phase) => <option key={phase.id} value={phase.id}>{phase.title}</option>)}
          </select>
        </label>
        <label className="catalog-filter">
          <span>Filtrar por status</span>
          <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as TopicStatus | 'Todos')}>
            <option value="Todos">Todos os status</option>
            {topicStatuses.map((status) => <option key={status} value={status}>{status}</option>)}
          </select>
        </label>
      </div>

      <div className="catalog-view-actions">
        <button className="text-button" type="button" onClick={() => { setExpandedGroups(allGroupIds); setExpandedSubjects(allSubjectIds) }}>Expandir tudo</button>
        <button className="text-button" type="button" onClick={() => { setExpandedGroups([]); setExpandedSubjects([]) }}>Recolher tudo</button>
        {(searchActive || expandedGroups.length > 0) && <button className="text-button" type="button" onClick={() => { setQuery(''); setStatusFilter('Todos'); setPhaseFilter('Todas'); setExpandedGroups([]); setExpandedSubjects([]) }}>Limpar filtros</button>}
        <span>{visibleTopics.length} tópico(s) visível(is)</span>
      </div>

      <div className="catalog-layout">
        <nav className="dashboard-panel catalog-browser" aria-label="Matérias do roadmap">
          <p className="muted-note catalog-order-note">Ordem oficial das 20 matérias. Tópicos suplementares e a trilha paralela DSA + LeetCode aparecem ao final, fora do progresso geral. Pré-requisitos continuam valendo mesmo entre trilhas: dois tópicos de Arquitetura de software dependem de fundamentos de Python (suplementar) e só são liberados quando ele estiver concluído.</p>
          {groups.map((group) => {
            const visibleGroupTopics = group.entries.filter(({ topic }) => visibleIds.has(topic.id))
            if (!visibleGroupTopics.length) return null
            const groupOpen = expandedGroups.includes(group.id) || visibleGroupTopics.some(({ topic }) => topic.id === selectedTopicId) || searchActive
            const visibleCompleted = visibleGroupTopics.filter(({ topic }) => getCatalogTopicStatus(topic.id, records) === 'Concluído').length
            const label = trackLabel(group.track)
            return (
              <details className={`catalog-phase catalog-group catalog-track-${group.track}`} key={group.id} open={groupOpen} onToggle={(event) => toggleItem(expandedGroups, group.id, event.currentTarget.open, setExpandedGroups)}>
                <summary>
                  <span>
                    {group.track === 'principal' && <span className="catalog-group-index" aria-hidden="true">{areas.findIndex(({ id }) => id === group.id) + 1}. </span>}
                    {group.title}
                    {label && <small className={`track-badge track-${group.track}`}>{label}</small>}
                  </span>
                  <small>{visibleCompleted}/{visibleGroupTopics.length}</small>
                </summary>
                <div className="catalog-phase-body">
                  {group.track !== 'principal' && <p className="muted-note">{group.description}</p>}
                  {group.subjects.map((subject) => {
                    const topics = subject.entries.filter(({ topic }) => visibleIds.has(topic.id))
                    if (!topics.length) return null
                    const subjectOpen = expandedSubjects.includes(subject.id) || topics.some(({ topic }) => topic.id === selectedTopicId) || searchActive
                    const completed = topics.filter(({ topic }) => getCatalogTopicStatus(topic.id, records) === 'Concluído').length
                    return (
                      <details className="catalog-subject" key={subject.id} open={subjectOpen} onToggle={(event) => toggleItem(expandedSubjects, subject.id, event.currentTarget.open, setExpandedSubjects)}>
                        <summary><span>{subject.title}</span><small>{completed}/{topics.length}</small></summary>
                        <ul className="catalog-topic-list">
                          {topics.map(({ topic }) => {
                            const status = getCatalogTopicStatus(topic.id, records)
                            const hasPrerequisites = !!topic.prerequisites?.length
                            const options = getStatusOptions(topic, records)
                            return (
                              <li key={topic.id}>
                                <div className={`catalog-topic-row${topic.id === selectedTopicId ? ' selected' : ''}`}>
                                  <button className="catalog-topic" type="button" onClick={() => onOpenTopic(topic.id)} aria-current={topic.id === selectedTopicId ? 'page' : undefined} title={topic.title}>
                                    <span className={`catalog-status-dot status-${statusClass(status)}`} aria-hidden="true" />
                                    <span className="catalog-topic-title">{topic.title}</span>
                                    {topic.priority && <small className={`priority priority-${statusClass(topic.priority)}`}>{topic.priority}</small>}
                                    {hasPrerequisites && <span className="prerequisite-marker" title="Possui pré-requisitos" aria-label="Possui pré-requisitos">↳</span>}
                                  </button>
                                  <label className="topic-status-compact" title={`Status: ${status}. Seleção salva imediatamente.`}>
                                    <span className="sr-only">Status de {topic.title}</span>
                                    <select
                                      value={status}
                                      disabled={savingTopicId === topic.id || (status === 'Bloqueado' && options.length === 1 && options[0] === 'Bloqueado')}
                                      onChange={(event) => {
                                        const nextStatus = event.target.value as TopicStatus
                                        void updateStatus(topic.id, nextStatus)
                                      }}
                                    >
                                      {options.map((item) => <option key={item} value={item}>{item === 'Bloqueado' ? 'Não iniciado' : item === 'Disponível' ? 'Não iniciado' : item}</option>)}
                                    </select>
                                    {savingTopicId === topic.id && <span className="topic-status-saving" aria-live="polite">Salvando…</span>}
                                  </label>
                                </div>
                                {topic.subtopics.length > 0 && <ul className="catalog-subtopic-list">{topic.subtopics.map((item) => <li key={item.id}>{item.title}</li>)}</ul>}
                              </li>
                            )
                          })}
                        </ul>
                      </details>
                    )
                  })}
                </div>
              </details>
            )
          })}
          {visibleTopics.length === 0 && <p className="muted-note">Nenhum tópico corresponde à busca e aos filtros atuais. Limpe os filtros para ver o roadmap completo.</p>}
        </nav>

        {selected ? (
          <article className="dashboard-panel catalog-topic-detail" aria-labelledby="catalog-selected-topic">
            <span className="eyebrow">{selected.phaseTitle} · {selected.subjectTitle}{selected.phaseParallel ? ' · trilha paralela' : ''}</span>
            <h3 id="catalog-selected-topic">{selected.topic.title}</h3>
            {selected.topic.origin && <p className="muted-note">{selected.topic.origin === 'recuperado' ? 'Nome recuperado das fontes históricas locais.' : 'Tema proposto para a trilha de entrevistas.'}</p>}
            <div className="topic-status-actions" role="group" aria-label="Marcar progresso do tópico">
              <button className={`status-action${selectedStatus === 'Bloqueado' || selectedStatus === 'Disponível' ? ' active' : ''}`} type="button" disabled={savingTopicId === selected.topic.id} onClick={() => void updateStatus(selected.topic.id, notStartedStatus(selected.topic, records))}>Não iniciado</button>
              <button className={`status-action${selectedStatus === 'Em andamento' ? ' active' : ''}`} type="button" disabled={savingTopicId === selected.topic.id} onClick={() => void updateStatus(selected.topic.id, 'Em andamento')}>Em andamento</button>
              <button className={`status-action${selectedStatus === 'Concluído' ? ' active' : ''}`} type="button" disabled={savingTopicId === selected.topic.id || (missingPrerequisites.length > 0 && selectedStatus !== 'Concluído')} onClick={() => void updateStatus(selected.topic.id, 'Concluído')}>Concluído</button>
            </div>
            <p className="muted-note" role="status">
              Status atual: <strong>{selectedStatus}</strong>.
              {selectedStatus === 'Bloqueado' && ' Conclua os pré-requisitos para liberar este tópico.'}
              {missingPrerequisites.length > 0 && selectedStatus !== 'Concluído' && ` Faltam ${missingPrerequisites.length} pré-requisito(s) para concluir.`}
              {savingTopicId === selected.topic.id && ' Salvando…'}
            </p>
            {selectedRecord?.data.completedAt && <p><strong>{selectedStatus === 'Concluído' ? 'Concluído em' : 'Última conclusão registrada'}:</strong> {selectedRecord.data.completedAt}</p>}
            {!!getCompletionHistory(selectedRecord).length && <p className="muted-note">Conclusões anteriores: {getCompletionHistory(selectedRecord).join(', ')}</p>}
            {selected.topic.priority && <p><strong>Prioridade:</strong> {selected.topic.priority}</p>}
            {selectedEvidence && (
              <section className="topic-detail-section evidence-panel" aria-labelledby="topic-evidence-title">
                <h4 id="topic-evidence-title">Evidências do tópico · somente leitura</h4>
                <p><strong>Veredito:</strong> {selectedEvidence.verdict === 'suficiente' ? 'Suficiente' : selectedEvidence.verdict === 'ja_concluido' ? 'Já concluído' : 'Insuficiente'} · nível {selectedEvidence.level}{selectedEvidence.provisionalLevel ? ' provisório' : ''}</p>
                {selectedEvidence.provisionalCriteria && <p className="muted-note">Critérios provisórios: os subtópicos deste tópico são usados como critérios.</p>}
                {selectedEvidence.checklist.length > 0 && (
                  <ul className="evidence-checklist">
                    {selectedEvidence.checklist.map((item) => (
                      <li className={item.met ? 'met' : 'pending'} key={item.id}>
                        <strong>{item.met ? '✓' : '○'} {item.label}</strong>
                        <span>{item.detail}</span>
                      </li>
                    ))}
                  </ul>
                )}
                {selectedEvidence.targets.length > 0 && (
                  <div className="evidence-targets">
                    <strong>Estado dos requisitos</strong>
                    <ul>{selectedEvidence.targets.map((target) => (
                      <li key={target.id}><span>{target.text}</span><small>{target.state.replaceAll('_', ' ')}</small></li>
                    ))}</ul>
                  </div>
                )}
                {selectedEvidence.warnings.length > 0 && <ul className="evidence-warnings">{selectedEvidence.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>}
                {selectedEvidence.counts.distinctDays === 0 && <p className="muted-note">Nenhuma evidência importada para este tópico.</p>}
                <div className="session-preview-actions">
                  <button className="secondary-button" type="button" disabled={completionBusy} onClick={() => void previewCompletion(selected.topic.id)}>
                    {completionBusy ? 'Calculando…' : 'Revisar conclusão'}
                  </button>
                </div>
                {completionPreview && (
                  <section className="session-import-preview" aria-label="Prévia de conclusão">
                    <p><strong>Confirmação explícita necessária.</strong> Nenhuma alteração foi gravada.</p>
                    {completionPreview.evaluations.map((evaluation) => (
                      <p key={evaluation.topicId}>
                        {evaluation.topicId}: {evaluation.eligibleForConfirmation ? 'conclusão liberada' : 'pendências impedem a conclusão'}
                      </p>
                    ))}
                    {completionPreview.conflicts.length > 0 && <p className="form-error">Há divergências sincronizadas; o reparo não é automático.</p>}
                    <label className="approval-check">
                      <input type="checkbox" checked={completionApproved} onChange={(event) => setCompletionApproved(event.target.checked)} />
                      Li o veredito e confirmo concluir este tópico.
                    </label>
                    <button className="primary-button" type="button" disabled={!completionApproved || completionBusy || !completionPreview.evaluations.some(({ eligibleForConfirmation }) => eligibleForConfirmation)} onClick={() => void approveCompletion(selected.topic.id)}>
                      {completionBusy ? 'Registrando…' : 'Confirmar conclusão'}
                    </button>
                  </section>
                )}
              </section>
            )}
            {!!selected.topic.prerequisites?.length && (
              <section className="topic-detail-section"><h4>Pré-requisitos</h4>
                <ul>{selected.topic.prerequisites.map((id) => {
                  const required = allTopics.find(({ topic }) => topic.id === id)
                  const status = getCatalogTopicStatus(id, records)
                  return <li key={id}><button className="topic-link" type="button" onClick={() => onOpenTopic(id)}>{required?.topic.title ?? id}</button> · {status}</li>
                })}</ul>
              </section>
            )}
            {selected.topic.objective && <section className="topic-detail-section"><h4>Objetivo</h4><p>{selected.topic.objective}</p></section>}
            {selected.topic.material && <section className="topic-detail-section"><h4>Material externo</h4><a href={selected.topic.material.url} target="_blank" rel="noopener noreferrer">{selected.topic.material.title} — {selected.topic.material.author}</a></section>}
            {selected.topic.exercise && <section className="topic-detail-section"><h4>Exercício</h4><p>{selected.topic.exercise}</p></section>}
            {selected.topic.completionCriteria && <section className="topic-detail-section"><h4>Critério de conclusão</h4><p>{selected.topic.completionCriteria}</p></section>}
            {!selected.topic.objective && !selected.topic.material && !selected.topic.exercise && !selected.topic.completionCriteria && <p className="muted-note">Este tópico ainda não possui objetivo, exercício e critério de conclusão detalhados. Ele permanece no roadmap como referência de sequência.</p>}
            {selected.topic.subtopics.length > 0 && <section className="topic-detail-section"><h4>Subtópicos</h4><ul>{selected.topic.subtopics.map(({ id, title }) => <li key={id}>{title}</li>)}</ul></section>}
            {!!getCatalogStatusHistory(selectedRecord).length && (
              <section className="topic-detail-section"><h4>Histórico de status</h4>
                <ol className="status-history">{getCatalogStatusHistory(selectedRecord).map((entry, index) => <li key={`${entry.at}-${index}`}><strong>{entry.status}</strong> · {formatTimestamp(entry.at)}</li>)}</ol>
              </section>
            )}
            {!selectedRecord && <p className="muted-note">Nenhum registro local para este tópico. O status exibido é calculado pelos pré-requisitos e não foi gravado.</p>}
          </article>
        ) : (
          <aside className="dashboard-panel catalog-topic-detail catalog-empty-detail">
            <span className="eyebrow">Detalhes do tópico</span>
            <h3>Selecione um tópico</h3>
            <p>O painel mostra objetivo, pré-requisitos, materiais, exercício, critério de conclusão, data e histórico do progresso.</p>
            {nextTopic && <button className="primary-button" type="button" onClick={() => onOpenTopic(nextTopic.topic.id)}>Abrir recomendação: {nextTopic.topic.title}</button>}
          </aside>
        )}
      </div>

      {/* Painel duplicado removido: as áreas já aparecem na linha do tempo da Visão Geral e nos grupos do catálogo. */}
    </div>
  )
}
