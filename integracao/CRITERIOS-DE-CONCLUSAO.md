# Critérios de conclusão de tópicos (importador v3)

Este documento descreve como o Dashboard avalia as evidências registradas nos relatórios v3
(`schema_version: 3`) e decide se um tópico pode ser concluído. A implementação está em
`src/learningEvidence.ts`; as classificações ficam em `src/topicEvidenceProfiles.ts`.

## Princípios

- O relatório (Gemini ou outro assistente) **só registra evidências e sugere** um status.
- O Dashboard calcula o veredito. Um tópico só é concluído com veredito **suficiente** e
  **confirmação explícita da usuária** na interface.
- Cobertura (`explicado`, `praticado`, `revisado`) indica o que foi estudado; **não comprova domínio**.
- A quantidade de evidências é proporcional à complexidade do tópico (níveis 1 a 3).
- As evidências nunca são apagadas nem reescritas; o veredito é recalculado a partir de todos os relatórios.

## Requisitos de um tópico

1. **Subtópicos**: sempre são requisitos.
   - Tópicos sem critério oficial (137 dos 165) usam os subtópicos como **critérios provisórios**.
     A avaliação mostra o aviso "Critérios provisórios".
2. **Critérios de conclusão**: quando o catálogo traz `completionCriteria`, o texto é dividido por `;`
   em itens com IDs estáveis `<topicId>#c1`, `<topicId>#c2`… Eles são requisitos **adicionais**.
3. **Critérios específicos**: um perfil em `topicEvidenceProfiles.ts` pode substituir os critérios
   oficiais. Use `supersedes` para que evidências ligadas a IDs anteriores continuem contando.
   Evidências sem correspondência ficam preservadas e aparecem como "não contadas".

Cada exercício e cada demonstração precisam indicar os subtópicos (e, quando houver, os critérios)
a que se referem. Um exercício comum cobre no máximo 2 subtópicos; uma `tarefa_integrada`
cobre pelo menos 2 e conta como **um** sucesso.

## Classificação dos eventos

| Registro no relatório | Classificação |
|---|---|
| `acertou` + `Independente` | Sucesso independente |
| `acertou` + `Dica leve` | Sucesso |
| `acertou` + `Orientação guiada` ou `Apoio completo` | Prática |
| `parcial` (qualquer ajuda) | Prática |
| `errou` (qualquer ajuda) | Falha |
| `nao_tentado` | Ignorado |

## Estado de cada requisito

Os eventos são ordenados por `session.started_at`, depois `report_id`, depois a ordem no relatório.

| Estado | Quando |
|---|---|
| `sem_evidencia` | Nenhum evento ligado |
| `em_pratica` | Só prática |
| `demonstrado` | Existe sucesso e nenhuma falha depois do último sucesso |
| `falha_pendente` | O último evento decisivo (sucesso ou falha) foi uma falha |

- Uma falha afeta **somente** os requisitos ligados àquele exercício.
- Prática após uma falha não recupera o requisito; é preciso um novo sucesso.
- Sucessos anteriores à falha continuam no histórico e voltam a contar após a recuperação.

## Distribuição dos sucessos

Cada sucesso é creditado a **um único** subtópico, escolhido entre os subtópicos ligados ao exercício
(o que tiver menos créditos; empate pela ordem do catálogo). Cada subtópico aceita no máximo
`teto(mínimo do nível ÷ número de subtópicos)` créditos. Assim, vários acertos sobre um único
subtópico não comprovam o tópico inteiro. Os sucessos independentes seguem a mesma regra.

## Mínimos por nível

| Requisito | Nível 1 | Nível 2 | Nível 3 |
|---|---|---|---|
| Sucessos distribuídos | 2 | 3 | 4 |
| Dos quais independentes | 1 | 2 | 3 |
| Demonstração de explicação | 1 | 1 | 1 |
| Aplicação | — | 1 | 1, em tarefa integrada |
| Dias diferentes com evidência | 1 | 2 | 2 |
| Revisão espaçada | — | — | Sucesso ligado a um subtópico `revisado`, ≥ 3 dias após o primeiro dia de evidência |

Além disso, em todos os níveis:

- todos os subtópicos e critérios precisam estar `demonstrado`;
- todos os pré-requisitos precisam estar `Concluído`.

"Tarefa integrada" para o nível 3 é uma demonstração de aplicação com `integrated: true` ou um
exercício `tarefa_integrada` com sucesso.

## Classificação da complexidade

O nível **nunca** é deduzido automaticamente. Cada tópico recebe uma nota de 1 a 3 em três dimensões:

| Dimensão | 1 | 2 | 3 |
|---|---|---|---|
| Natureza | Conceito isolado ou definição | Técnica com escolhas e diagnóstico | Integração ou decisões de projeto |
| Integração | Usado sozinho | Combina 1 ou 2 outros tópicos | Orquestra várias camadas |
| Transferência esperada | Reproduzir o que foi visto | Resolver problema novo semelhante | Aplicar em projeto real |

- **Nível = maior das três notas.**
- Ter poucos pré-requisitos **não** diminui o nível. Muitos pré-requisitos podem justificar nota maior em integração.
- Tópicos sem classificação usam o **nível 2 provisório** (conservador), com aviso na avaliação.
- Cada classificação registra notas, justificativa e data (`classifiedAt`). As classificações são
  propostas em lotes e só entram na tabela depois de revisadas.
- Reclassificar ou trocar critérios não apaga evidências: o veredito é recalculado.

## Vereditos

| Veredito | Significado |
|---|---|
| `suficiente` | Todos os itens do checklist atendidos; a confirmação da usuária é liberada |
| `insuficiente` | Há itens pendentes; o checklist diz quais |
| `ja_concluido` | O tópico já está concluído; nunca é rebaixado. Falha recente gera recomendação de revisão |

O veredito traz `evaluatorVersion`, `criteriaSetId` (identifica o conjunto de requisitos usado),
os IDs das evidências consideradas e o estado de cada requisito. Mesma entrada, mesmo resultado.

## Efeito no status

- Conclusão: somente com veredito `suficiente` **e** confirmação da usuária.
- Tópico `Disponível` ou `Bloqueado` estudado passa a `Em andamento`, salvo sugestão `manter`.
- Tópico `Concluído` nunca é rebaixado por importação.

## Exemplos (`web.fundamentos.http`, nível 2 provisório)

Subtópicos: `.1` métodos e semântica, `.2` status codes, `.3` headers, corpo e cache.

| Caso | Evidências | Veredito |
|---|---|---|
| A | Dia 10: `.1` acertou (Independente), `.2` acertou (Dica leve), explicação. Dia 12: `.3` acertou (Independente), aplicação | Suficiente |
| B | 4 acertos independentes só em `.1`, em dois dias | Insuficiente: 1 sucesso creditado; `.2` e `.3` sem evidência |
| C | Caso A + dia 14: `.2` errou | Insuficiente: `.2` com falha pendente; `.1` e `.3` continuam demonstrados |
| D | Caso C + dia 15: `.2` acertou (Dica leve) | Suficiente novamente |
| E | Tudo em um único dia, sugestão "Concluído" | Insuficiente (falta o 2º dia) + aviso sobre a sugestão |
| F | Todos os acertos com Apoio completo | Insuficiente: só prática |

Esses casos são verificados em `tests/learningEvidence.test.mjs`.
