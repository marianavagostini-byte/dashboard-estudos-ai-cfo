import type { OperationPlan } from './studyReportStore'
import type { ImportReportResult } from './useImportReport'

interface ImportReportDialogProps {
  isImporting: boolean
  importResult: ImportReportResult
  operationPlan?: OperationPlan
  hasReport: boolean
  confirmImport: () => Promise<void>
  cancelImport: () => void
}

export function ImportReportDialog({
  isImporting,
  importResult,
  operationPlan,
  hasReport,
  confirmImport,
  cancelImport,
}: ImportReportDialogProps) {
  const canConfirm = hasReport && operationPlan?.outcome === 'aplicar' && !isImporting && !importResult.success
  return (
    <div className="import-dialog-backdrop" role="presentation">
      <section className="import-dialog" role="dialog" aria-modal="true" aria-labelledby="import-dialog-title" aria-describedby="import-dialog-description">
        <h2 id="import-dialog-title">Prévia de importação</h2>
        <p id="import-dialog-description">
          {isImporting
            ? 'Validando ou gravando o relatório…'
            : importResult.success
              ? 'Relatório importado com sucesso.'
              : operationPlan?.outcome === 'ja_importado'
                ? 'Este relatório já consta no histórico.'
                : hasReport
                  ? 'Revise o plano antes de confirmar a importação.'
                  : 'Não foi possível preparar a prévia do relatório.'}
        </p>

        {operationPlan && operationPlan.outcome === 'aplicar' && (
          <div className="import-preview-summary">
            <p>{operationPlan.adds.length} registro(s) novo(s) serão gravados.</p>
            <p>{operationPlan.statusChanges.length} status de tópico serão atualizados.</p>
          </div>
        )}
        {importResult.durationMinutes !== undefined && <p>Duração: {importResult.durationMinutes} minutos</p>}
        {importResult.warnings.length > 0 && (
          <ul role="list" className="import-warnings">
            {importResult.warnings.map((warning, index) => <li key={`${index}-${warning}`}>{warning}</li>)}
          </ul>
        )}

        <div className="import-dialog-actions">
          {canConfirm && <button type="button" className="import-button" onClick={() => void confirmImport()} disabled={isImporting}>Confirmar importação</button>}
          <button type="button" className="secondary-button" onClick={cancelImport} disabled={isImporting}>
            {importResult.success || operationPlan?.outcome === 'ja_importado' ? 'Fechar' : 'Cancelar'}
          </button>
        </div>
      </section>
    </div>
  )
}
