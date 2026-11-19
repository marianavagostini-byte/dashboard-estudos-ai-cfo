import { openDatabase } from './studyDatabase'
import type { StudyRecord } from './studyData'
import {
  completionRepairRecordPrefix,
  planCompletionRepair,
  unresolvedCompletionConflicts,
  type CompletionRepairDecision,
  type CompletionRepairPreview,
} from './completionRepair'
import type { CompletionConflict } from './studyReportStore'

const recordsStore = 'records'

function completeTransaction(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onabort = () => reject(transaction.error ?? new Error('A gravação local foi cancelada.'))
    transaction.onerror = () => reject(transaction.error ?? new Error('Falha ao gravar os dados locais.'))
  })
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

export async function previewCompletionRepair(conflict: CompletionConflict, decision: CompletionRepairDecision): Promise<CompletionRepairPreview> {
  const now = new Date()
  return planCompletionRepair({
    records: await readAllRecords(),
    conflict,
    decision,
    now: now.toISOString(),
    today: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`,
    newDecisionId: () => `${completionRepairRecordPrefix}previa`,
  })
}

export async function applyCompletionRepair(
  conflict: CompletionConflict,
  decision: CompletionRepairDecision,
  options: { approvedByUser: boolean; previewToken: string },
): Promise<CompletionRepairPreview> {
  if (options.approvedByUser !== true) throw new Error('O reparo exige aprovação explícita da usuária.')
  if (!options.previewToken) throw new Error('Token da prévia do reparo ausente.')
  const database = await openDatabase()
  const transaction = database.transaction(recordsStore, 'readwrite')
  const done = completeTransaction(transaction)
  const store = transaction.objectStore(recordsStore)
  let plan: CompletionRepairPreview | undefined
  let failure: unknown
  const fail = (error: unknown) => {
    failure ??= error
    try { transaction.abort() } catch { /* a transação já terminou */ }
  }
  try {
    const request = store.getAll()
    request.onsuccess = () => {
      try {
        const now = new Date()
        plan = planCompletionRepair({
          records: request.result as StudyRecord[],
          conflict,
          decision,
          now: now.toISOString(),
          today: `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`,
          newDecisionId: () => `${completionRepairRecordPrefix}${crypto.randomUUID()}`,
        })
        if (plan.token !== options.previewToken) throw new Error('Os dados mudaram desde a prévia do reparo. Refaça a prévia; nada foi gravado.')
        const addWrite = store.add(plan.add!)
        addWrite.onerror = () => fail(addWrite.error ?? new Error('Falha ao gravar a decisão imutável.'))
        if (plan.put) {
          const putWrite = store.put(plan.put)
          putWrite.onerror = () => fail(putWrite.error ?? new Error('Falha ao restaurar o status do tópico.'))
        }
      } catch (error) {
        fail(error)
      }
    }
    request.onerror = () => fail(request.error ?? new Error('Não foi possível ler os registros locais.'))
  } catch (error) {
    fail(error)
  }
  try { await done } catch (error) { throw failure ?? error }
  if (failure) throw failure
  if (!plan) throw new Error('O reparo não foi concluído.')
  return plan
}

export async function listCompletionRepairs(): Promise<CompletionConflict[]> {
  return unresolvedCompletionConflicts(await readAllRecords())
}
