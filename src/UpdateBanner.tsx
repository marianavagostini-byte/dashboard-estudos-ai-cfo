import { usePwaUpdate } from './pwa'

export function UpdateBanner() {
  const { updateAvailable, applyUpdate } = usePwaUpdate()
  if (!updateAvailable) return null
  return (
    <div className="update-banner" role="status">
      <span>Nova versão disponível. Seus dados ficam salvos neste aparelho.</span>
      <button type="button" onClick={applyUpdate}>Atualizar</button>
    </div>
  )
}
