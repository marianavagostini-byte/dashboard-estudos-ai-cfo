import { isImmutableV3RecordId, type StudyRecord } from './studyData'

/**
 * Motor de sincronização incremental (sem rede nem IndexedDB, testável em memória).
 *
 * Estratégia (servidor como árbitro único, revisão por registro):
 * - Cada linha no servidor tem `rev`, incrementada a cada versão aceita.
 * - O aparelho guarda, por registro, a `rev` e a assinatura (hash do conteúdo)
 *   da última versão canônica que recebeu do servidor.
 * - Ao enviar, informa a `baseRev` em que a edição se baseou:
 *     baseRev == rev atual -> edição sequencial: aceita (independe do relógio).
 *     baseRev <  rev atual -> edição concorrente: o servidor escolhe de forma
 *       determinística (maior updatedAt; empate -> maior md5 do conteúdo).
 * - O servidor devolve SEMPRE a versão canônica de cada registro enviado; o
 *   aparelho a grava se o registro local não mudou durante o envio.
 * - Só é marcado como sincronizado o conteúdo idêntico ao canônico do servidor.
 * - O IndexedDB continua sendo a fonte local e o cache offline. Nada é apagado.
 */

export interface SyncedEntry {
  rev: number
  sig: string
  /** updatedAt da versão canônica confirmada (detecta restauração de backup antigo). */
  updatedAt?: string
}

export interface SeenEntry {
  rev: number
  updatedAt: string
}

export interface SyncState {
  version: 2
  userId: string
  /** Maior `server_updated_at` já recebido (relógio do servidor). */
  cursor: string | null
  /** id -> revisão e assinatura da última versão canônica confirmada. */
  synced: Record<string, SyncedEntry>
  /** id -> versão mais recente vista no servidor (aplicada ou não). */
  seen: Record<string, SeenEntry>
}

export interface ApplyItem {
  record: StudyRecord
  /** Assinatura esperada do registro local (null = não existe). */
  expected: string | null
}

export type ApplyOutcome = 'applied' | 'changed'

export interface LocalSyncStore {
  listRecords(): Promise<StudyRecord[]>
  /** Grava cada registro somente se o local ainda tiver a assinatura esperada (atômico). */
  applyIfUnchanged(items: ApplyItem[]): Promise<Map<string, ApplyOutcome>>
  loadSyncState(): Promise<unknown>
  saveSyncState(state: SyncState): Promise<void>
}

export interface RemoteRow {
  record: unknown
  rev: number
  serverUpdatedAt: string
}

export interface PushItem {
  record: StudyRecord
  baseRev: number
}

export interface PushResult {
  id: string
  accepted: boolean
  rev: number
  record: unknown
}

export interface RemoteSyncStore {
  pull(since: string | null): Promise<RemoteRow[]>
  push(items: PushItem[]): Promise<PushResult[]>
}

export interface SyncResult {
  pulled: number
  pushed: number
  rejected: number
  /** Dados locais pertencem a outra conta: nada foi baixado nem enviado. */
  blocked?: 'accountMismatch'
  /** Registros restaurados (mais antigos que a versão já sincronizada) aguardando decisão. */
  held: string[]
}

export interface SyncOptions {
  /** Confirmação explícita para mesclar os dados deste aparelho com outra conta. */
  allowAccountMerge?: boolean
  /** Decisão explícita para registros retidos: enviar a restauração ou manter a nuvem. */
  restoreDecision?: 'propagate' | 'discard'
}

/** Janela de sobreposição para não perder linhas confirmadas fora de ordem no servidor. */
export const pullOverlapMs = 5 * 60 * 1000
export const pushBatchSize = 200

/** JSON com chaves ordenadas: o mesmo conteúdo gera sempre o mesmo texto. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (value && typeof value === 'object') {
    const entries = Object.keys(value as Record<string, unknown>)
      .filter((key) => (value as Record<string, unknown>)[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stableStringify((value as Record<string, unknown>)[key])}`)
    return `{${entries.join(',')}}`
  }
  return JSON.stringify(value)
}

/**
 * Assinatura do conteúdo (cyrb53 sobre JSON estável).
 * Relatórios v3 sem sessão foram gravados localmente com timestamps vazios;
 * ao sincronizar, o envio os normaliza para o epoch. Essa é a mesma versão
 * semântica do registro imutável, então a assinatura reconhece a equivalência
 * sem sobrescrever o registro local nem o remoto. Qualquer outra diferença
 * continua gerando assinatura diferente e bloqueando a sincronização.
 */
export function recordSignature(record: StudyRecord): string {
  const canonical = isImmutableV3RecordId(record.id)
    ? {
        ...record,
        createdAt: record.createdAt || new Date(0).toISOString(),
        updatedAt: record.updatedAt || new Date(0).toISOString(),
      }
    : record
  const text = stableStringify(canonical)
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    h1 = Math.imul(h1 ^ code, 2654435761)
    h2 = Math.imul(h2 ^ code, 1597334677)
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
  return `${(h2 >>> 0).toString(16).padStart(8, '0')}${(h1 >>> 0).toString(16).padStart(8, '0')}:${text.length}`
}

/** Converte timestamps do Postgres (microssegundos, +00:00) em milissegundos de forma portátil (Safari). */
export function parseServerTimestamp(value: string): number {
  const normalized = value.replace(' ', 'T').replace(/(\.\d{3})\d+/, '$1').replace(/([+-]\d{2})$/, '$1:00')
  const time = Date.parse(normalized)
  if (Number.isNaN(time)) throw new Error(`Data inválida recebida do servidor: ${value}`)
  return time
}

function pullSince(cursor: string | null): string | null {
  if (!cursor) return null
  return new Date(parseServerTimestamp(cursor) - pullOverlapMs).toISOString()
}

function readState(stored: unknown): SyncState | undefined {
  const candidate = stored as Partial<SyncState> | undefined
  if (candidate && candidate.version === 2 && typeof candidate.userId === 'string' && candidate.synced) {
    return {
      version: 2,
      userId: candidate.userId,
      cursor: candidate.cursor ?? null,
      synced: { ...candidate.synced },
      seen: { ...(candidate.seen ?? {}) },
    }
  }
  return undefined
}

/** Conta à qual os dados locais já foram vinculados (null = nunca sincronizado). */
export function boundUserId(stored: unknown): string | null {
  return readState(stored)?.userId ?? null
}

export async function runSync(
  local: LocalSyncStore,
  remote: RemoteSyncStore,
  userId: string,
  validateRecord: (input: unknown) => StudyRecord,
  options: SyncOptions = {},
): Promise<SyncResult> {
  const stored = readState(await local.loadSyncState())
  // Troca de conta: os registros locais pertencem a outra conta. Sem confirmação
  // explícita, nada é baixado (não mistura contas no aparelho) nem enviado.
  if (stored && stored.userId !== userId && !options.allowAccountMerge) {
    return { pulled: 0, pushed: 0, rejected: 0, blocked: 'accountMismatch', held: [] }
  }
  const state: SyncState = stored && stored.userId === userId
    ? stored
    : { version: 2, userId, cursor: null, synced: {}, seen: {} }
  let pulled = 0
  let rejected = 0

  // 1) Baixa as versões canônicas alteradas no servidor desde o cursor.
  const rows = await remote.pull(pullSince(state.cursor))
  let maxCursor = state.cursor ? parseServerTimestamp(state.cursor) : -Infinity
  let maxCursorRaw = state.cursor
  const incoming = new Map<string, { record: StudyRecord; rev: number }>()
  for (const row of rows) {
    const time = parseServerTimestamp(row.serverUpdatedAt)
    if (time > maxCursor) {
      maxCursor = time
      maxCursorRaw = row.serverUpdatedAt
    }
    try {
      const record = validateRecord(row.record)
      const previous = incoming.get(record.id)
      if (!previous || row.rev > previous.rev) incoming.set(record.id, { record, rev: row.rev })
      if (!state.seen[record.id] || row.rev > state.seen[record.id].rev) {
        state.seen[record.id] = { rev: row.rev, updatedAt: record.updatedAt }
      }
    } catch {
      rejected += 1 // registro remoto inválido: ignorado, nunca gravado localmente
    }
  }

  if (incoming.size > 0) {
    const localById = new Map((await local.listRecords()).map((record) => [record.id, record]))
    const toApply: ApplyItem[] = []
    const remoteSig = new Map<string, string>()
    for (const [id, { record, rev }] of incoming) {
      const known = state.synced[id]
      if (known && known.rev >= rev) continue // já temos esta revisão (sobreposição do cursor)
      const sig = recordSignature(record)
      remoteSig.set(id, sig)
      const current = localById.get(id)
      const currentSig = current ? recordSignature(current) : null
      if (currentSig === sig) {
        state.synced[id] = { rev, sig, updatedAt: record.updatedAt }
      } else if (!current || currentSig === known?.sig) {
        toApply.push({ record, expected: currentSig }) // sem edição local pendente
      }
      // Edição local pendente: mantém a local; o envio a seguir decide no servidor.
    }
    if (toApply.length > 0) {
      const outcomes = await local.applyIfUnchanged(toApply)
      for (const { record } of toApply) {
        if (outcomes.get(record.id) !== 'applied') continue
        pulled += 1
        state.synced[record.id] = { rev: incoming.get(record.id)!.rev, sig: remoteSig.get(record.id)!, updatedAt: record.updatedAt }
      }
    }
  }
  state.cursor = maxCursorRaw
  await local.saveSyncState(state)

  // 2) Envia o que difere da última versão canônica; aplica a resposta do servidor.
  const changed = (await local.listRecords()).filter((record) => state.synced[record.id]?.sig !== recordSignature(record))
  const changedImmutable = changed.find((record) =>
    isImmutableV3RecordId(record.id)
    && (state.synced[record.id]?.sig !== undefined || state.seen[record.id] !== undefined))
  if (changedImmutable) {
    throw new Error(`O registro v3 imutável ${changedImmutable.id} diverge da versão já sincronizada; nenhuma alteração foi enviada.`)
  }
  // Restauração de backup: o registro local ficou MAIS ANTIGO que a versão que
  // este próprio aparelho já sincronizou. Não é enviado sem decisão explícita.
  // (Uma edição concorrente mais antiga que a de outro aparelho NÃO é restauração:
  // segue a arbitragem normal do servidor.)
  const knownRev = (id: string) => Math.max(state.synced[id]?.rev ?? 0, state.seen[id]?.rev ?? 0)
  const isRestore = (record: StudyRecord) => {
    const syncedAt = state.synced[record.id]?.updatedAt
    return syncedAt !== undefined && Date.parse(record.updatedAt) < Date.parse(syncedAt)
  }
  const held: string[] = []
  const items: PushItem[] = []
  for (const record of changed) {
    if (!isRestore(record)) {
      items.push({ record, baseRev: state.synced[record.id]?.rev ?? 0 })
    } else if (options.restoreDecision === 'propagate') {
      items.push({ record, baseRev: knownRev(record.id) }) // edição sobre a versão vista: substitui a nuvem
    } else if (options.restoreDecision === 'discard') {
      items.push({ record, baseRev: 0 }) // concorrente e mais antiga: o servidor devolve a versão da nuvem
    } else {
      held.push(record.id)
    }
  }
  let pushed = 0
  for (let index = 0; index < items.length; index += pushBatchSize) {
    const batchItems = items.slice(index, index + pushBatchSize)
    const batch = batchItems.map(({ record }) => record)
    const sentSig = new Map(batch.map((record) => [record.id, recordSignature(record)]))
    const results = await remote.push(batchItems)
    const toApply: ApplyItem[] = []
    const canonicalById = new Map<string, SyncedEntry>()
    for (const result of results) {
      if (!sentSig.has(result.id)) continue
      let canonical: StudyRecord
      try {
        canonical = validateRecord(result.record)
      } catch {
        rejected += 1
        continue
      }
      const sig = recordSignature(canonical)
      if (sig === sentSig.get(result.id)) {
        state.synced[result.id] = { rev: result.rev, sig, updatedAt: canonical.updatedAt }
        if (result.accepted) pushed += 1
      } else {
        // O servidor manteve outra versão: grava a canônica se o local não mudou desde o envio.
        canonicalById.set(result.id, { sig, rev: result.rev, updatedAt: canonical.updatedAt })
        toApply.push({ record: canonical, expected: sentSig.get(result.id)! })
      }
    }
    if (toApply.length > 0) {
      const outcomes = await local.applyIfUnchanged(toApply)
      for (const { record } of toApply) {
        if (outcomes.get(record.id) !== 'applied') continue // mudou de novo: será reenviado
        pulled += 1
        state.synced[record.id] = canonicalById.get(record.id)!
      }
    }
    await local.saveSyncState(state)
  }

  return { pulled, pushed, rejected, held }
}
