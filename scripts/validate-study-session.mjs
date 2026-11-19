import { readFile } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'

const root = resolve(fileURLToPath(new URL('..', import.meta.url)))

function transpileToDataUrl(source, replacements = []) {
  let rewritten = source
  for (const [specifier, url] of replacements) {
    rewritten = rewritten.replaceAll(`from '${specifier}'`, `from '${url}'`)
  }
  const { outputText, diagnostics } = ts.transpileModule(rewritten, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    reportDiagnostics: true,
  })
  const errors = diagnostics.filter(({ category }) => category === ts.DiagnosticCategory.Error)
  if (errors.length) throw new Error(errors.map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')).join('\n'))
  return `data:text/javascript;base64,${Buffer.from(outputText).toString('base64')}`
}

async function main() {
  const inputPath = resolve(root, process.argv[2] ?? 'integracao/entrada-chatgpt.json')
  if (!inputPath.startsWith(`${root}${sep}`)) throw new Error('O arquivo de sessão deve estar dentro do repositório.')
  const [dataSource, roadmapSource, sessionSource, catalogSource, topicSessionSource, profilesSource, evidenceSource, reportSource, sessionJson] = await Promise.all([
    readFile(resolve(root, 'src/studyData.ts'), 'utf8'),
    readFile(resolve(root, 'src/learningRoadmap.ts'), 'utf8'),
    readFile(resolve(root, 'src/studySession.ts'), 'utf8'),
    readFile(resolve(root, 'src/studyCatalog.ts'), 'utf8'),
    readFile(resolve(root, 'src/studyTopicSession.ts'), 'utf8'),
    readFile(resolve(root, 'src/topicEvidenceProfiles.ts'), 'utf8'),
    readFile(resolve(root, 'src/learningEvidence.ts'), 'utf8'),
    readFile(resolve(root, 'src/studyReport.ts'), 'utf8'),
    readFile(inputPath, 'utf8'),
  ])
  const envelope = JSON.parse(sessionJson)
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) throw new Error('A sessão deve ser um objeto JSON.')
  if (envelope.schema_version === 3) {
    const catalogUrl = transpileToDataUrl(catalogSource)
    const profilesUrl = transpileToDataUrl(profilesSource)
    const evidenceUrl = transpileToDataUrl(evidenceSource, [['./studyCatalog', catalogUrl], ['./topicEvidenceProfiles', profilesUrl]])
    const reportUrl = transpileToDataUrl(reportSource, [['./studyCatalog', catalogUrl], ['./learningEvidence', evidenceUrl]])
    const { parseStudyReportJson } = await import(reportUrl)
    const { evaluateTopicEvidence } = await import(evidenceUrl)
    const report = parseStudyReportJson(sessionJson)
    console.log(`Relatório v3 válido: ${report.report_id}`)
    console.log(`Sessão: ${report.session.started_at} (${report.session.duration_minutes} min); tópicos: ${report.studies.length}; origem: ${report.source}`)
    console.log('Avaliação apenas deste relatório (sem histórico; pré-requisitos considerados concluídos):')
    for (const study of report.studies) {
      const evaluation = evaluateTopicEvidence({ topicId: study.topic_id, reports: [report], currentStatus: 'Em andamento', statusOf: () => 'Concluído' })
      const pending = evaluation.checklist.filter(({ met }) => !met).map(({ label }) => label)
      console.log(`- ${study.topic_id}: ${evaluation.verdict} (nível ${evaluation.level}${evaluation.provisionalLevel ? ' provisório' : ''}; sugestão: ${study.suggested_status})${pending.length ? `; pendente: ${pending.join(' | ')}` : ''}`)
    }
  } else if (envelope.schema_version === 2) {
    const catalogUrl = transpileToDataUrl(catalogSource)
    const topicSessionUrl = transpileToDataUrl(topicSessionSource, [['./studyCatalog', catalogUrl]])
    const { parseTopicStudySessionJson } = await import(topicSessionUrl)
    const session = parseTopicStudySessionJson(sessionJson)
    console.log(`Sessão v2 válida: ${session.session_id}`)
    console.log(`Data: ${session.date}; tópicos: ${session.topic_updates.length}; origem: ${session.source}`)
  } else {
    const dataUrl = transpileToDataUrl(dataSource)
    const roadmapUrl = transpileToDataUrl(roadmapSource, [['./studyData', dataUrl]])
    const sessionUrl = transpileToDataUrl(sessionSource, [
      ['./studyData', dataUrl],
      ['./learningRoadmap', roadmapUrl],
    ])
    const { parseStudySessionJson } = await import(sessionUrl)
    const session = parseStudySessionJson(sessionJson)
    console.log(`Sessão v1 válida: ${session.session_id}`)
    console.log(`Data: ${session.date}; módulos: ${session.modules.length}; exercícios: ${session.exercises.length}; atualizações do roadmap: ${session.roadmap_updates.length}`)
  }
  console.log('Validação somente leitura; nenhum arquivo ou dado do dashboard foi alterado.')
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
