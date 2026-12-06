/*
 * Gravação atômica dos relatórios v3 e das confirmações de conclusão no IndexedDB.
 *
 * Fica em módulo separado de studyDatabase.ts para não alterar os imports desse arquivo
 * (e, com isso, os testes existentes dos importadores v1 e v2). Usa o mesmo banco, o
 * mesmo store `records` e a mesma sincronização: todo registro gravado aqui é enviado
 * pela fila normal, sem mudança no motor de sincronização.
 *
 * Ordem obrigatória: validar e calcular o SHA-256 ANTES de abrir a transação (operações
 * assíncronas encerram transações do IndexedDB). Dentro da transação, tudo é síncrono:
 * reler os registros, recalcular a avaliação, conferir o token da prévia e gravar.
 * Qualquer falha aborta a transação inteira.
 */
import { openDatabase } from './studyDatabase'
import type { StudyRecord } from './studyData'
import { computeReportFingerprint, parseStudyReportJson, validateStudyReport, type StudyReport } from './studyReport'
import {
  confirmationRecordPrefix,
  findCompletionConflicts,
  planStudyReportOperation,
  type CompletionConflict,
  type OperationPlan,
} from './studyReportStore'

/** Mesmo nome de store usado por studyDatabase.ts. */
const recordsStore = 'records'

function completeTransaction(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(transaction.error ?? new Error('A gravação local foi cancelada.'))
    transaction.onerror = () => reject(transaction.error ?? new Error('Falha ao gravar os dados locais.'))
  })
}

export function localDate(date = new Date()): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

async function readAllRecords(): Promise<StudyRecord[]> {
  const database = await openDatabase()
  const transaction = database.transaction(recordsStore, 'readonly')
  const done = completeTransaction(transaction)
  const request = transaction.objectStore(recordsStore).getAll()
  const records = await new Promise<StudyRecord[]>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result as StudyRecord[])
    request.onerror = () => reject(request.error ?? new Error('Não foi possível ler os registros locais.'))
  })
  await done
  return records
}

interface PreparedReport { report: StudyReport; fingerprint: string }

/** Validação estrita e SHA-256, sempre fora de qualquer transação. */
async function prepareReport(input: unknown, options: { allowFreeStudies?: boolean } = {}): Promise<PreparedReport> {
  const report = typeof input === 'string'
    ? parseStudyReportJson(input, { allowFreeStudies: options.allowFreeStudies, historical: true })
    : validateStudyReport(input, { allowFreeStudies: options.allowFreeStudies })
  return { report, fingerprint: await computeReportFingerprint(report) }
}

const previewConfirmationId = (topicId: string) => `${confirmationRecordPrefix}${topicId}:previa`

export interface OperationOptions {
  confirmCompletion?: readonly string[]
  allowFreeStudies?: boolean
}

/** Prévia somente leitura: avaliação com histórico completo, plano de status e token. */
export async function previewStudyReport(input: unknown, options: OperationOptions = {}): Promise<OperationPlan> {
  const { report, fingerprint } = await prepareReport(input, { allowFreeStudies: options.allowFreeStudies })
  const now = new Date()
  return planStudyReportOperation({
    records: await readAllRecords(), report, fingerprint,
    confirmCompletion: options.confirmCompletion ?? [],
    now: now.toISOString(), today: localDate(now), newConfirmationId: previewConfirmationId,
  })
}

/** Prévia somente leitura de conclusões baseadas no histórico já importado. */
export async function previewTopicCompletion(topicIds: readonly string[]): Promise<OperationPlan> {
  const now = new Date()
  return planStudyReportOperation({
    records: await readAllRecords(), report: null, fingerprint: null, confirmCompletion: topicIds,
    now: now.toISOString(), today: localDate(now), newConfirmationId: previewConfirmationId,
  })
}

export interface CommitOptions extends OperationOptions {
  approvedByUser: boolean
  /** Token devolvido pela prévia aprovada. */
  previewToken: string
}

export interface OperationResult {
  outcome: OperationPlan['outcome']
  reportId: string | null
  statusChanges: OperationPlan['statusChanges']
  confirmations: OperationPlan['confirmations']
  warnings: string[]
}

async function commit(prepared: PreparedReport | null, options: CommitOptions): Promise<OperationResult> {
  if (options.approvedByUser !== true) throw new Error('A gravação exige aprovação explícita da usuária na prévia.')
  if (typeof options.previewToken !== 'string' || !options.previewToken) throw new Error('Token da prévia ausente; refaça a prévia.')
  const database = await openDatabase()
  const transaction = database.transaction(recordsStore, 'readwrite')
  const done = completeTransaction(transaction)
  const store = transaction.objectStore(recordsStore)
  const now = new Date()
  let failure: unknown
  let plan: OperationPlan | undefined
  const fail = (error: unknown) => {
    failure ??= error
    try { transaction.abort() } catch { /* transação já finalizada; o erro sai por `done` */ }
  }

  try {
    const request = store.getAll()
    request.onsuccess = () => {
      try {
        // Tudo síncrono a partir daqui: releitura, revalidação e gravação na mesma transação.
        plan = planStudyReportOperation({
          records: request.result as StudyRecord[],
          report: prepared?.report ?? null,
          fingerprint: prepared?.fingerprint ?? null,
          confirmCompletion: options.confirmCompletion ?? [],
          now: now.toISOString(),
          today: localDate(now),
          newConfirmationId: (topicId) => `${confirmationRecordPrefix}${topicId}:${crypto.randomUUID()}`,
        })
        if (plan.token !== options.previewToken) {
          throw new Error('Os dados mudaram desde a prévia (outra aba ou sincronização). Refaça a prévia; nada foi gravado.')
        }
        if (plan.outcome === 'ja_importado') return
        const watch = (write: IDBRequest) => {
          write.onerror = () => { failure ??= write.error ?? new Error('Falha ao gravar um registro.') }
        }
        // Registros imutáveis com add: se o ID já existir, o banco recusa e a transação é abortada.
        for (const record of plan.adds) watch(store.add(record))
        for (const record of plan.puts) watch(store.put(record))
      } catch (error) {
        fail(error)
      }
    }
    request.onerror = () => fail(request.error ?? new Error('Não foi possível ler os registros locais.'))
  } catch (error) {
    fail(error)
  }

  try {
    await done
  } catch (error) {
    throw failure ?? error
  }
  if (failure) throw failure
  if (!plan) throw new Error('A operação não foi concluída.')
  return {
    outcome: plan.outcome,
    reportId: plan.reportId,
    statusChanges: plan.statusChanges,
    confirmations: plan.confirmations,
    warnings: plan.warnings,
  }
}

/** Importa um relatório v3 (e, se pedido, confirma conclusões) numa única transação. */
export async function importStudyReport(input: unknown, options: CommitOptions): Promise<OperationResult> {
  const prepared = await prepareReport(input, { allowFreeStudies: options.allowFreeStudies })
  return commit(prepared, options)
}

/** Confirma conclusões com base no histórico já importado, numa única transação. */
export async function confirmTopicCompletion(topicIds: readonly string[], options: Omit<CommitOptions, 'confirmCompletion'>): Promise<OperationResult> {
  if (topicIds.length === 0) throw new Error('Informe pelo menos um tópico para concluir.')
  return commit(null, { ...options, confirmCompletion: topicIds })
}

/** Divergências entre confirmações e status atual. Somente leitura; nunca repara. */
export async function listCompletionConflicts(): Promise<CompletionConflict[]> {
  return findCompletionConflicts(await readAllRecords())
}
