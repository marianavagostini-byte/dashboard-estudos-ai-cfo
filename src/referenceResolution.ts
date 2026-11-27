import type { StudyPhase } from './studyCatalog'

export function normalizeTitle(value: string): string {
  return value.normalize('NFC').trim().replace(/\s+/g, ' ').toLocaleLowerCase('pt-BR')
}

export function findSubjectByTitle(
  catalog: readonly StudyPhase[],
  title: string
): { id: string; title: string } | undefined {
  const normalized = normalizeTitle(title)
  for (const phase of catalog) {
    for (const subject of phase.subjects) {
      if (normalizeTitle(subject.title) === normalized) {
        return { id: subject.id, title: subject.title }
      }
    }
  }
  return undefined
}

export function findTopicByTitle(
  catalog: readonly StudyPhase[],
  subjectId: string,
  topicId: string
): { id: string; title: string; phaseId: string } | undefined {
  for (const phase of catalog) {
    for (const subject of phase.subjects) {
      if (subject.id !== subjectId) continue
      for (const topic of subject.topics) {
        if (topic.id === topicId || normalizeTitle(topic.title) === normalizeTitle(topicId)) {
          return { id: topic.id, title: topic.title, phaseId: phase.id }
        }
      }
    }
  }
  return undefined
}

export function findSubtopicByTitle(
  catalog: readonly StudyPhase[],
  subjectId: string,
  topicId: string,
  subtopicTitle: string
): { id: string; title: string } | undefined {
  for (const phase of catalog) {
    for (const subject of phase.subjects) {
      if (subject.id !== subjectId) continue
      for (const topic of subject.topics) {
        if (topic.id !== topicId) continue
        for (const subtopic of topic.subtopics) {
          if (normalizeTitle(subtopic.title) === normalizeTitle(subtopicTitle)) {
            return { id: subtopic.id, title: subtopic.title }
          }
        }
      }
    }
  }
  return undefined
}
