import { useCallback, useState } from 'react'
import { parseStudyReportJson, studyReportLimits, type StudyReport } from './studyReport'
import { previewStudyReport, importStudyReport as importStudyReportDb } from './studyReportDatabase'
import type { OperationPlan } from './studyReportStore'

export interface ImportReportResult {
  success: boolean
  warnings: string[]
  durationMinutes?: number
}

export function useImportReport(onImportSuccess?: () => Promise<void>) {
  const [isImporting, setIsImporting] = useState(false)
  const [importResult, setImportResult] = useState<ImportReportResult>({ success: false, warnings: [] })
  const [operationPlan, setOperationPlan] = useState<OperationPlan>()
  const [report, setReport] = useState<StudyReport>()
  const allowFreeStudies = true

  const handleFile = useCallback(async (file: File) => {
    setIsImporting(true)
    setImportResult({ success: false, warnings: [] })
    setOperationPlan(undefined)
    setReport(undefined)
    try {
      if (file.size > studyReportLimits.maxBytes) {
        throw new Error('O relatório excede o limite máximo de 64 KB.')
      }
      const text = await file.text()
      // Historical mode retains compatibility with reports produced by earlier versions.
      const parsedReport = parseStudyReportJson(text, { historical: true, allowFreeStudies })
      const plan = await previewStudyReport(text, { allowFreeStudies })
      setReport(parsedReport)
      setOperationPlan(plan)
      if (plan.outcome === 'ja_importado') {
        setImportResult({
          success: false,
          warnings: [...plan.warnings, 'Este relatório já foi importado anteriormente.'],
          durationMinutes: parsedReport.session?.duration_minutes,
        })
      } else {
        setImportResult({ success: false, warnings: plan.warnings, durationMinutes: parsedReport.session?.duration_minutes })
      }
    } catch (error) {
      setImportResult({
        success: false,
        warnings: [error instanceof Error ? error.message : 'Erro desconhecido ao processar o arquivo.'],
      })
    } finally {
      setIsImporting(false)
    }
  }, [])

  const handleFileSelect = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0]
    if (file) void handleFile(file)
    // Allow selecting the same file again after cancelling or correcting it.
    event.currentTarget.value = ''
  }, [handleFile])

  const handleDragOver = useCallback((event: React.DragEvent<HTMLElement>) => {
    event.preventDefault()
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy'
  }, [])

  const handleDrop = useCallback((event: React.DragEvent<HTMLElement>) => {
    event.preventDefault()
    const file = event.dataTransfer.files?.[0]
    if (file) void handleFile(file)
  }, [handleFile])

  const confirmImport = useCallback(async () => {
    if (!report || !operationPlan || operationPlan.outcome === 'ja_importado') return
    setIsImporting(true)
    try {
      const result = await importStudyReportDb(report, { approvedByUser: true, previewToken: operationPlan.token, allowFreeStudies })
      setImportResult({
        success: result.outcome === 'aplicar',
        warnings: result.warnings,
        durationMinutes: report.session?.duration_minutes,
      })
      if (result.outcome === 'aplicar') await onImportSuccess?.()
    } catch (error) {
      setImportResult({
        success: false,
        warnings: [error instanceof Error ? error.message : 'Erro durante a gravação do relatório.'],
        durationMinutes: report.session?.duration_minutes,
      })
      // A failed commit may mean the database changed after the preview. Require a fresh preview.
      setOperationPlan(undefined)
    } finally {
      setIsImporting(false)
    }
  }, [onImportSuccess, operationPlan, report])

  const cancelImport = useCallback(() => {
    setImportResult({ success: false, warnings: [] })
    setOperationPlan(undefined)
    setReport(undefined)
  }, [])

  return {
    isImporting,
    importResult,
    operationPlan,
    hasReport: report !== undefined,
    handleFileSelect,
    handleDragOver,
    handleDrop,
    confirmImport,
    cancelImport,
  }
}

