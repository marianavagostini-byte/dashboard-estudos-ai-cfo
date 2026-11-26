import { useCallback, useState } from 'react'
import { parseStudyReportJson, type StudyReport, type StudyReportValidationOptions } from './studyReport'
import { importStudyReport as importStudyReportDb } from './studyReportDatabase'
import { type StudySessionImportResult } from './studyDatabase'
import { studyCatalog } from './studyCatalog'
import { normalizeTitle } from './referenceResolution'

export interface ImportReportResult {
  success: boolean
  error?: string
  warnings: string[]
  subjectId?: string
  phaseId?: string
  topicId?: string
  subtopicIds?: string[]
  durationMinutes?: number
}

interface DroppedFile extends DragEvent {
  dataTransfer: DataTransfer & { files: File[] }
}

export function useImportReport() {
  const [isImporting, setIsImporting] = useState(false)
  const [importResult, setImportResult] = useState<ImportReportResult>({
    success: false,
    warnings: [],
  })

  const handleFileSelect = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files[0]
    if (file) {
      handleFile(file)
    }
  }, [])

  const handleDragOver = useCallback((event: DragEvent) => {
    event.preventDefault()
    event.dataTransfer!.effectAllowed = 'copy'
  }, [])

  const handleDrop = useCallback((event: DragEvent) => {
    event.preventDefault()
    event.dataTransfer!.effectAllowed = 'copy'
    const files = event.dataTransfer!.files
    if (files.length > 0) {
      const file = files[0]
      if (file.name.endsWith('.json')) {
        handleFile(file)
      }
    }
  }, [])

  const handleFile = useCallback(async (file: File) => {
    setIsImporting(true)
    setImportResult({ success: false, warnings: [] })

    try {
      const text = await file.text()
      const result = await parseAndImport(text)
      setImportResult(result)
    } catch (error) {
      setImportResult({
        success: false,
        warnings: [error instanceof Error ? error.message : 'Erro desconhecido ao processar o arquivo.'],
      })
    } finally {
      setIsImporting(false)
    }
  }, [])

  const parseAndImport = async (text: string): Promise<ImportReportResult> => {
    // Step 1: Validate JSON and basic structure
    let report: StudyReport
    try {
      report = parseStudyReportJson(text, { historical: true })
    } catch (error) {
      return {
        success: false,
        warnings: [error instanceof Error ? error.message : 'O arquivo não contém um relatório JSON válido.'],
      }
    }

    // Step 2: Resolve references automatically
    const resolutionResults: { subjectId: string; phaseId: string; topicId: string; subtopicIds: string[]; warnings: string[] }[] = []

    for (const study of report.studies) {
      const result = resolveStudyReferences(study)
      resolutionResults.push(result)
    }

    // Step 3: Calculate duration if possible
    let durationMinutes = report.session.duration_minutes

    // Step 4: Build the import result
    const allWarnings: string[] = []
    const subjectIds: string[] = []
    const phaseIds: string[] = []
    const topicIds: string[] = []
    const subtopicIdArrays: string[][] = []

    for (const result of resolutionResults) {
      allWarnings.push(...result.warnings)
      subjectIds.push(result.subjectId)
      phaseIds.push(result.phaseId)
      topicIds.push(result.topicId)
      subtopicIdArrays.push(result.subtopicIds)
    }

    // Step 5: Import to database
    try {
      const importResult = await importStudyReportDb(report, { approvedByUser: true, previewToken: '' })

      return {
        success: true,
        warnings: allWarnings,
        subjectId: subjectIds[0],
        phaseId: phaseIds[0],
        topicId: topicIds[0],
        subtopicIds: subtopicIdArrays[0],
        durationMinutes,
      }
    } catch (error) {
      return {
        success: false,
        warnings: [error instanceof Error ? error.message : 'Erro ao gravar no banco de dados.'],
      }
    }
  }

  const resolveStudyReferences = (study: ReportStudy): {
    subjectId: string
    phaseId: string
    topicId: string
    subtopicIds: string[]
    warnings: string[]
  } => {
    const warnings: string[] = []

    // Resolve subject by title
    const subjectMatch = findSubjectByTitle(normalizeTitle(study.subject_id))
    if (!subjectMatch) {
      warnings.push(`Matéria "${study.subject_id}" não encontrada no catálogo.`)
      return {
        subjectId: '',
        phaseId: '',
        topicId: '',
        subtopicIds: [],
        warnings,
      }
    }

    const phase = studyCatalog.find((p) => p.subjects.some((s) => s.id === subjectMatch.id))
    const phaseId = phase?.id ?? ''

    // Resolve topic by title
    const topicMatch = findTopicByTitle(studyCatalog, subjectMatch.id, study.topic_id)
    if (!topicMatch) {
      warnings.push(`Tópico "${study.topic_id}" não encontrado no catálogo.`)
      return {
        subjectId: subjectMatch.id,
        phaseId: phaseId,
        topicId: '',
        subtopicIds: [],
        warnings,
      }
    }

    // Resolve subtopics by titles
    const subtopicIds: string[] = []
    for (const subtopicTitle of study.subtopics.map((s) => s.title)) {
      const subtopicMatch = findSubtopicByTitle(studyCatalog, subjectMatch.id, topicMatch.id, subtopicTitle)
      if (subtopicMatch) {
        subtopicIds.push(subtopicMatch.id)
      } else {
        warnings.push(`Subtópico "${subtopicTitle}" não encontrado.`)
      }
    }

    return {
      subjectId: subjectMatch.id,
      phaseId: phaseId,
      topicId: topicMatch.id,
      subtopicIds,
      warnings,
    }
  }

  return {
    isImporting,
    importResult,
    handleFileSelect,
    handleDragOver,
    handleDrop,
  }
}

import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, Button } from '@radix-ui/react-dialog'

interface ImportReportDialogProps {
  isImporting: boolean
  importResult: ImportReportResult
  onClose: () => void
}

export function ImportReportDialog({ isImporting, importResult, onClose }: ImportReportDialogProps) {
  return (
    <Dialog>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Prévia de importação</DialogTitle>
          <DialogDescription>
            {importResult.success
              ? 'Os dados foram reconhecidos automaticamente e importados com sucesso.'
              : 'Houveram problemas na prévia do relatório.'}
        </DialogDescription>
        </DialogHeader>

        {importResult.warnings.length > 0 && (
          <DialogDescription>
            <ul style={{ listStyle: 'none', padding: 0 }}>
              {importResult.warnings.map((warning, index) => (
                <li key={index} style={{ color: 'var(--foreground)', fontSize: '0.875rem' }}>
                  {warning}
                </li>
              ))}
            </ul>
          </DialogDescription>
        )}

        {/* Show recognized data summary */}
        {importResult.subjectId && (
          <div style={{ margin: '1rem 0', padding: '0.5rem', background: 'var(--card)', borderRadius: '0.5rem' }}>
            <p style={{ margin: 0, fontSize: '0.875rem' }}>
              <strong>Matéria:</strong> {importResult.subjectId}
              {importResult.phaseId && (
                <>
                  <strong> • Fase:</strong>{" "}
                  {importResult.phaseId}
                </>
              )}
              {importResult.topicId && (
                <>
                  <strong> • Tópico:</strong>{" "}
                  {importResult.topicId}
                </>
              )}
              {importResult.subtopicIds.length > 0 && (
                <>
                  <strong> - Subtópicos:</strong>{" "}
                  {importResult.subtopicIds.length}
                </>
              )}
            </p>
          </div>
        )}

        {importResult.durationMinutes && (
          <p style={{ margin: '0.5rem 0', fontSize: '0.875rem' }}>
            <strong>Duração:</strong> {importResult.durationMinutes} minutos
          </p>
        )}

        <div style={{ marginTop: '1rem', display: 'flex', gap: '0.5rem' }}>
          <Button
            variant="outline"
            onClick={onClose}
            disabled={isImporting}
          >
            Confirmar
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}