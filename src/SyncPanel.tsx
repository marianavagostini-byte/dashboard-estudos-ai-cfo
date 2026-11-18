import { useState, type FormEvent } from 'react'
import type { CloudSync, SyncStatus } from './cloudSync'

const statusLabels: Record<SyncStatus, string> = {
  disabled: 'Sincronização não configurada',
  signedOut: 'Sincronização desligada',
  syncing: 'Sincronizando…',
  synced: 'Sincronizado',
  offline: 'Offline — alterações salvas localmente',
  error: 'Erro na sincronização',
  accountMismatch: 'Sincronização pausada: outra conta',
}

export function SyncPanel({ sync }: { sync: CloudSync }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [loginError, setLoginError] = useState('')
  const [confirming, setConfirming] = useState<'' | 'merge' | 'propagate' | 'discard'>('')

  if (sync.status === 'disabled') return null

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setLoginError('')
    try {
      await sync.signIn(email.trim(), password)
      setPassword('')
    } catch (error) {
      setLoginError(error instanceof Error ? error.message : 'Não foi possível entrar.')
    } finally {
      setBusy(false)
    }
  }

  const time = sync.lastSyncedAt ? new Date(sync.lastSyncedAt).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) : ''

  return (
    <div className={`sync-panel sync-${sync.status}`}>
      <p className="sync-status" role="status" aria-live="polite">
        <span className="sync-dot" />
        <span>
          {sync.status === 'synced' && sync.heldCount > 0 ? 'Sincronizado, com restauração pendente' : statusLabels[sync.status]}
          {sync.status === 'synced' && time ? ` · ${time}` : ''}
        </span>
      </p>
      {sync.message && <p className="sync-message">{sync.message}</p>}
      {sync.status === 'accountMismatch' && (
        confirming === 'merge' ? (
          <p className="sync-actions">
            <span>Enviar TODOS os registros deste aparelho para {sync.email}?</span>
            <button type="button" onClick={() => { setConfirming(''); void sync.confirmAccountMerge() }}>Confirmar</button>
            <button type="button" onClick={() => setConfirming('')}>Cancelar</button>
          </p>
        ) : (
          <p className="sync-actions">
            <button type="button" onClick={() => setConfirming('merge')}>Mesclar com esta conta…</button>
          </p>
        )
      )}
      {sync.heldCount > 0 && sync.status !== 'accountMismatch' && (
        <div className="sync-message" role="alert">
          <p className="sync-message">{sync.heldCount} registro(s) restaurado(s) de backup são mais antigos que a versão sincronizada e não foram enviados.</p>
          {confirming === 'propagate' || confirming === 'discard' ? (
            <p className="sync-actions">
              <span>{confirming === 'propagate' ? 'Substituir a versão da nuvem pela restaurada?' : 'Descartar a restauração e usar a versão da nuvem?'} Um backup deste aparelho será baixado antes.</span>
              <button type="button" onClick={() => { const decision = confirming; setConfirming(''); void sync.resolveRestore(decision) }}>Confirmar</button>
              <button type="button" onClick={() => setConfirming('')}>Cancelar</button>
            </p>
          ) : (
            <p className="sync-actions">
              <button type="button" onClick={() => setConfirming('propagate')}>Enviar restauração…</button>
              <button type="button" onClick={() => setConfirming('discard')}>Manter nuvem…</button>
            </p>
          )}
        </div>
      )}
      {sync.status === 'signedOut' ? (
        <details className="sync-login">
          <summary>Entrar para sincronizar</summary>
          <form onSubmit={(event) => void submit(event)}>
            <input type="email" autoComplete="username" placeholder="E-mail" value={email} onChange={(event) => setEmail(event.target.value)} required />
            <input type="password" autoComplete="current-password" placeholder="Senha" value={password} onChange={(event) => setPassword(event.target.value)} required />
            <button className="secondary-button" type="submit" disabled={busy}>{busy ? 'Entrando…' : 'Entrar'}</button>
            {loginError && <p className="sync-message" role="alert">{loginError}</p>}
          </form>
        </details>
      ) : (
        <p className="sync-actions">
          <span title={sync.email ?? ''}>{sync.email}</span>
          <button type="button" onClick={sync.requestSync} disabled={sync.status === 'syncing'}>Sincronizar</button>
          <button type="button" onClick={() => void sync.signOut()}>Sair</button>
        </p>
      )}
    </div>
  )
}
