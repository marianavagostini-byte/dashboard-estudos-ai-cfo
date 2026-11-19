# Persistência dos relatórios v3

Como os relatórios de estudo v3 e as confirmações de conclusão são gravados no IndexedDB e
sincronizados. Regras de avaliação: `CRITERIOS-DE-CONCLUSAO.md`.

Código: `src/studyReportStore.ts` (funções puras de planejamento) e
`src/studyReportDatabase.ts` (transação no IndexedDB). As proteções de imutabilidade também
valem para mesclagem de backup e sincronização local; não há mudanças em Supabase, RLS ou RPC.

## Registros

Todos usam o tipo `session`, já aceito por versões anteriores do app. Valores em `data` são texto.

### Relatório: `gemini-report:<report_id>`, imutável

| Campo | Conteúdo |
|---|---|
| `kind` | `studyReportV3` |
| `schemaVersion` | `3` |
| `reportId`, `fingerprint` | UUID do relatório e SHA-256 do conteúdo sem o `report_id` |
| `date`, `source` | Início da sessão e origem |
| `topicIds` | Lista JSON dos tópicos estudados |
| `report` | Relatório validado completo, em JSON |

`createdAt` e `updatedAt` são o fim da sessão. O registro é **determinístico**: o mesmo relatório
importado em dois aparelhos gera registros idênticos, que o servidor reconhece como iguais.
O SHA-256 é calculado sobre UTF-8 do JSON canônico com chaves ordenadas recursivamente e sem
`report_id`. Ao carregar, o Dashboard recalcula o hash antes da avaliação; conteúdo inválido ou
divergente fica preservado, mas em quarentena e não conta como evidência. A representação mantém
compatibilidade com os fingerprints v3 já persistidos.

### Confirmação de conclusão: `topic-completion:<topicId>:<uuid>`, imutável

Gravada somente quando a usuária confirma a conclusão. Guarda: `confirmedAt`, `confirmedByUser`,
`completionDate`, `statusBefore`, `verdict`, `evaluatorVersion`, `criteriaSetId`, `level`,
`provisionalLevel`, `provisionalCriteria`, `criteriaSource`, `checklist`, `evidenceIds`,
`reportIds` e `triggeredByReportId`.

### Tópico: `roadmap-topic:<topicId>`

Registro existente, alterado só por `setCatalogTopicStatus`, que preserva `statusHistory` e
`completionHistory`. Ao concluir, recebe `completionConfirmationId`.

## Operações

1. `previewStudyReport(json, { confirmCompletion? })`: somente leitura. Valida, calcula o SHA-256,
   avalia cada tópico com **todo o histórico** e devolve o plano e o `token`.
2. `importStudyReport(json, { approvedByUser: true, previewToken, confirmCompletion? })`.
3. `previewTopicCompletion(topicIds)` e `confirmTopicCompletion(topicIds, { approvedByUser: true, previewToken })`:
   conclusão com base no histórico já importado.
4. `listCompletionConflicts()`: somente leitura.

### Dentro da transação

O SHA-256 é calculado **antes** de abrir a transação. Dentro dela, tudo é síncrono:

1. Reler todos os registros.
2. Recalcular o plano completo (duplicidade, pré-requisitos, avaliação).
3. Conferir o token da prévia. Se mudou, cancelar: "Os dados mudaram desde a prévia".
4. Gravar relatório e confirmações com `add` (nunca sobrescreve) e tópicos com `put`.

Qualquer erro de leitura, validação, gravação ou confirmação da transação aborta tudo.

O token cobre todos os relatórios, confirmações e registros de tópicos do catálogo, mais a
impressão digital do relatório. Registros de outros tipos não invalidam a prévia.

## Duplicidade

| Situação | Resultado |
|---|---|
| Mesmo `report_id`, mesmo conteúdo | `ja_importado`; nada é gravado |
| Mesmo `report_id`, conteúdo diferente (ou registro existente inválido) | Conflito; nada é gravado |
| Mesmo conteúdo, outro `report_id`, já presente no aparelho | Recusado como duplicado |
| Mesmo conteúdo com IDs diferentes vindos de aparelhos distintos | Os dois registros são preservados; só o de menor `report_id` conta como evidência |

A comparação de conteúdo usa o mesmo JSON estável da impressão digital e não depende da
ordem de chegada.

## Conclusões e pré-requisitos

- Nenhuma conclusão automática: o veredito suficiente e a sugestão do Gemini não concluem nada.
- Conclusão exige `confirmCompletion` com o tópico, veredito `suficiente` e pré-requisitos concluídos.
- Vários tópicos na mesma operação são concluídos na ordem das dependências. Um pré-requisito
  concluído antes, na mesma operação, conta para o tópico seguinte. Se qualquer um falhar, nada é gravado.
- Pré-requisito inexistente ou ciclo de dependências cancelam a operação antes de qualquer gravação.
- Tópico concluído nunca é rebaixado, e confirmar de novo é recusado.

## Sincronização

- Relatórios e confirmações têm IDs únicos e nunca mudam: não há conflito. Seguem pela fila normal.
- Na mesclagem, registros v3 existentes com o mesmo ID nunca são substituídos por uma versão
  mais recente do backup. Se uma versão sincronizada divergir localmente ou remotamente, a
  sincronização interrompe a gravação e informa o conflito em vez de alterar a confirmação.
- A substituição completa de backup continua sendo uma operação destrutiva separada, com
  prévia, backup de segurança e confirmação explícita; não equivale à mesclagem.
- O registro do tópico continua sujeito à regra existente (a edição mais recente vence; a versão
  substituída vai para `study_record_history` no servidor). Se uma edição concorrente vencer uma
  conclusão, a confirmação imutável continua existindo e `findCompletionConflicts` aponta
  `confirmado_sem_conclusao`. Se o tópico chegar antes da confirmação, aponta
  `confirmacao_nao_recebida` até a confirmação chegar.
- **Nada é reparado automaticamente.** O reparo depende de prévia e aprovação explícita.
- Conflitos podem ser restaurados ou mantidos pela interface. Restaurar uma conclusão exige
  pré-requisitos atuais concluídos. Manter o status atual não altera o tópico.
- Cada decisão aprovada cria um registro `topic-completion-repair:*` imutável. A confirmação
  original e o relatório não são apagados; a decisão identifica as confirmações, o status e a
  revisão do registro de tópico observados, então não oculta conflitos posteriores para o mesmo tópico.
- Relatórios guardados inválidos são preservados e ignorados com aviso.

## Compatibilidade

- Versões antigas do app aceitam os registros (tipo `session`, campos de texto) e não os mostram
  no histórico de sessões, que lista apenas IDs `chat-session:`.
- O contador geral registra somente sessões v1/v2 por compatibilidade. A interface de
  configurações mostra o histórico de relatórios e confirmações v3 e as pendências de conflito.
  Decisões de reparo são preservadas nos registros, backups e sincronização, mas não têm
  contador nem painel de histórico próprios. Esses registros não duplicam `chat-session:*`.
- Backups exportam e validam os registros novos normalmente.
