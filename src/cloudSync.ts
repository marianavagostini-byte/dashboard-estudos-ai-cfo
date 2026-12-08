import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { useCallback, useEffect, useRef, useState } from 'react'
import { applyIfUnchanged, exportData, listRecords, loadSyncState, saveSyncState } from './studyDatabase'
import { downloadBackupFile } from './backupDownload'
import { validateStudyRecords, type StudyRecord } from './studyData'
import { recordSignature, runSync, type PushResult, type SyncOptions, type RemoteRow, type RemoteSyncStore } from './syncEngine'

/* Somente a URL do projeto e a chave pública (publishable/anon) vão para o
   frontend. O acesso aos dados é protegido por RLS no banco (supabase/schema.sql). */
const supabaseUrl = import.meta.env.VITE_SUPABASE_URL as string | undefined
const supabaseKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined

export const cloudSyncConfigured = Boolean(supabaseUrl && supabaseKey)

let client: SupabaseClient | undefined
function getClient(): SupabaseClient {
  if (!cloudSyncConfigured) throw new Error('Sincronização não configurada.')
  client ??= createClient(supabaseUrl!, supabaseKey!, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
  })
  return client
}

const pageSize = 1000

function createRemote(supabase: SupabaseClient, userId: string): RemoteSyncStore {
  return {
    async pull(since) {
      const rows: RemoteRow[] = []
      for (let offset = 0; ; offset += pageSize) {
        let query = supabase
          .from('study_records')
          .select('record, rev, server_updated_at')
          .eq('user_id', userId)
          .order('server_updated_at', { ascending: true })
          .order('id', { ascending: true })
          .range(offset, offset + pageSize - 1)
        if (since) query = query.gt('server_updated_at', since)
        const { data, error } = await query
        if (error) throw new Error(error.message)
        for (const row of data ?? []) rows.push({ record: row.record, rev: Number(row.rev), serverUpdatedAt: row.server_updated_at as string })
        if (!data || data.length < pageSize) return rows
      }
    },
    async push(items) {
      const clean = items.map((i:any)=>({...i, record:{...i.record, updatedAt: i.record.updatedAt || i.record.createdAt || new Date(0).toISOString(), createdAt: i.record.createdAt || i.record.updatedAt || new Date(0).toISOString()}}))
      const { data, error } = await supabase.rpc('push_study_records', { items: clean })
      if (error) throw new Error(error.message)
      if (!Array.isArray(data)) throw new Error('Resposta inválida do servidor ao enviar registros.')
      return (data as PushResult[]).map((row) => ({ ...row, rev: Number(row.rev) }))
    },
  }
}

const validateRecord = (input: unknown): StudyRecord => validateStudyRecords([input])[0]

export type SyncStatus = 'disabled' | 'signedOut' | 'syncing' | 'synced' | 'offline' | 'error' | 'accountMismatch'

export interface CloudSync {
  status: SyncStatus
  email: string | null
  message: string
  lastSyncedAt: string | null
  /** Registros restaurados de backup aguardando decisão. */
  heldCount: number
  signIn(email: string, password: string): Promise<void>
  signOut(): Promise<void>
  requestSync(): void
  /** Mescla, após confirmação, os dados deste aparelho com a conta conectada. */
  confirmAccountMerge(): Promise<void>
  /** Decide a restauração retida; baixa antes um backup de segurança deste aparelho. */
  resolveRestore(decision: 'propagate' | 'discard'): Promise<void>
}

/**
 * Mantém o progresso sincronizado: ao abrir, ao voltar para a aba, ao reconectar,
 * a cada minuto com a aba visível e logo após alterações locais.
 * `onRemoteChanges` recarrega a tela quando chegam registros de outro dispositivo.
 */
export function useCloudSync(onRemoteChanges: () => Promise<void>): CloudSync {
  const [status, setStatus] = useState<SyncStatus>(cloudSyncConfigured ? 'signedOut' : 'disabled')
  const [email, setEmail] = useState<string | null>(null)
  const [userId, setUserId] = useState<string | null>(null)
  const [message, setMessage] = useState('')
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null)
  const [heldCount, setHeldCount] = useState(0)
  const running = useRef(false)
  const pending = useRef(false)
  const pendingOptions = useRef<SyncOptions>({})
  const timer = useRef<number | undefined>(undefined)
  const onChangesRef = useRef(onRemoteChanges)
  useEffect(() => { onChangesRef.current = onRemoteChanges }, [onRemoteChanges])

  useEffect(() => {
    if (!cloudSyncConfigured) return
    const supabase = getClient()
    void supabase.auth.getSession().then(({ data }) => {
      setUserId(data.session?.user.id ?? null)
      setEmail(data.session?.user.email ?? null)
    })
    const { data } = supabase.auth.onAuthStateChange((_event, session) => {
      setUserId(session?.user.id ?? null)
      setEmail(session?.user.email ?? null)
      if (!session) setStatus('signedOut')
    })
    return () => data.subscription.unsubscribe()
  }, [])

  const syncNow = useCallback(async (options: SyncOptions = {}) => {
    if (!cloudSyncConfigured || !userId) return
    if (running.current) {
      pending.current = true
      pendingOptions.current = { ...pendingOptions.current, ...options } // decisão não se perde
      return
    }
    if (!navigator.onLine) {
      setStatus('offline')
      return
    }
    running.current = true
    setStatus('syncing')
    try {
      let current = options
      do {
        pending.current = false
        const result = await runSync(
          { listRecords: () => listRecords(), applyIfUnchanged: (items) => applyIfUnchanged(items, recordSignature), loadSyncState, saveSyncState },
          createRemote(getClient(), userId),
          userId,
          validateRecord,
          current,
        )
        current = pendingOptions.current
        pendingOptions.current = {}
        if (result.blocked === 'accountMismatch') {
          setMessage('Os dados deste aparelho foram sincronizados com outra conta. Nada foi enviado nem baixado.')
          setStatus('accountMismatch')
          return
        }
        if (result.pulled > 0) await onChangesRef.current()
        setHeldCount(result.held.length)
        setMessage(result.rejected > 0 ? `${result.rejected} registro(s) remoto(s) inválido(s) ignorado(s).` : '')
      } while (pending.current)
      setLastSyncedAt(new Date().toISOString())
      setStatus('synced')
    } catch (error) {
      setStatus(navigator.onLine ? 'error' : 'offline')
      setMessage(error instanceof Error ? error.message : 'Falha na sincronização.')
    } finally {
      running.current = false
    }
  }, [userId])

  const requestSync = useCallback(() => {
    window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => void syncNow(), 1500)
  }, [syncNow])

  useEffect(() => {
    if (!userId) return
    const initial = window.setTimeout(() => void syncNow(), 0)
    const onVisible = () => { if (document.visibilityState === 'visible') void syncNow() }
    const onOnline = () => void syncNow()
    const onOffline = () => setStatus('offline')
    const interval = window.setInterval(() => { if (document.visibilityState === 'visible') void syncNow() }, 60_000)
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    return () => {
      window.clearTimeout(initial)
      window.clearInterval(interval)
      window.clearTimeout(timer.current)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', onOnline)
      window.removeEventListener('offline', onOffline)
    }
  }, [userId, syncNow])

  const confirmAccountMerge = useCallback(async () => {
    await syncNow({ allowAccountMerge: true })
  }, [syncNow])

  const resolveRestore = useCallback(async (decision: 'propagate' | 'discard') => {
    // Cópia de segurança antes de qualquer decisão: preserva a versão restaurada local.
    downloadBackupFile(await exportData())
    await syncNow({ restoreDecision: decision })
  }, [syncNow])

  const signIn = useCallback(async (address: string, password: string) => {
    const { error } = await getClient().auth.signInWithPassword({ email: address, password })
    if (error) throw new Error(error.message === 'Invalid login credentials' ? 'E-mail ou senha incorretos.' : error.message)
  }, [])

  // Sair não apaga nada do IndexedDB: os dados locais permanecem no dispositivo.
  const signOut = useCallback(async () => {
    await getClient().auth.signOut()
  }, [])

  return { status, email, message, lastSyncedAt, heldCount, signIn, signOut, requestSync, confirmAccountMerge, resolveRestore }
}
