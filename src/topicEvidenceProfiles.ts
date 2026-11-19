/*
 * Perfis de evidência por tópico do catálogo (importador v3).
 *
 * Cada entrada declara o nível de complexidade de um tópico segundo a rubrica de
 * integracao/CRITERIOS-DE-CONCLUSAO.md e, opcionalmente, critérios específicos que
 * substituem os critérios oficiais ou provisórios. O nível nunca é deduzido
 * automaticamente: tópicos sem entrada usam o nível padrão conservador e são
 * identificados como "nível provisório" na avaliação.
 *
 * Reclassificar ou trocar critérios não apaga evidências: elas ficam nos relatórios
 * importados e a avaliação é recalculada a partir deles. Use `supersedes` para que a
 * evidência ligada a critérios antigos continue contando para o critério novo.
 */

export type EvidenceLevel = 1 | 2 | 3

export interface DimensionScores {
  /** Natureza do conhecimento: 1 conceito isolado; 2 técnica com escolhas; 3 integração/decisões de projeto. */
  natureza: EvidenceLevel
  /** Integração com outros tópicos: 1 isolado; 2 combina 1–2 tópicos; 3 orquestra várias camadas. */
  integracao: EvidenceLevel
  /** Transferência esperada: 1 reproduzir; 2 resolver problema novo semelhante; 3 aplicar em projeto real. */
  transferencia: EvidenceLevel
}

export interface CustomCriterion {
  /** ID estável do critério, no formato `<topicId>#<sufixo>`. */
  id: string
  text: string
  /** IDs de critérios ou subtópicos anteriores cujas evidências passam a contar para este critério. */
  supersedes?: readonly string[]
}

export interface TopicEvidenceProfile {
  /** Notas da rubrica; o nível do tópico é o maior dos três valores. */
  scores: DimensionScores
  /** Justificativa da classificação, em uma ou duas frases. */
  rationale: string
  /** Data da classificação (AAAA-MM-DD). */
  classifiedAt: string
  /** Critérios específicos; quando presentes, substituem os critérios oficiais do catálogo. */
  criteria?: readonly CustomCriterion[]
}

/** Nível usado enquanto o tópico não for classificado (conservador; não presume tópico básico). */
export const defaultEvidenceLevel: EvidenceLevel = 2

export const defaultLevelRationale =
  'Tópico ainda não classificado pela rubrica: nível 2 aplicado como padrão conservador até a revisão.'

/**
 * Tabela revisada de classificações. Começa vazia de propósito: as classificações
 * são propostas em lotes e só entram aqui depois de revisadas.
 */
export const topicEvidenceProfiles: Readonly<Record<string, TopicEvidenceProfile>> = {}
