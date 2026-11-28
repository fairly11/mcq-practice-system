import groupData from '../data/linked-question-groups.json' with { type: 'json' };
import type { Question } from './model.ts';
import { getQuestionParagraphs } from './question-presentation.ts';

type LinkedQuestionGroup = { id: string; questionIds: string[]; sourcePages: number[] };
const groups: LinkedQuestionGroup[] = groupData;
const groupsByQuestion = new Map(groups.flatMap(group => group.questionIds.map(id => [id, group] as const)));

/** Curated source groups only: never associate cases by a similarity score. */
export function getLinkedQuestions(questionId: string, questions: Question[]): Question[] {
  const byId = new Map(questions.map(question => [question.id, question]));
  const question = byId.get(questionId);
  if (!question) return [];
  const group = groupsByQuestion.get(questionId);
  if (!group) return [question];
  // An incomplete catalogue must not silently create a partial linked case.
  if (group.questionIds.some(id => !byId.has(id))) return [question];
  return group.questionIds.map(id => byId.get(id)!);
}

/** Share whole identical paragraphs; each original stem is exactly recoverable. */
export function getSharedCase(questions: Question[]): { paragraphs: string[]; remaining: Record<string, string[]> } {
  const paragraphLists = questions.map(question => getQuestionParagraphs(question.questionText));
  let sharedCount = 0;
  if (paragraphLists.length > 1) {
    while (paragraphLists.every(paragraphs => paragraphs[sharedCount] !== undefined &&
      paragraphs[sharedCount] === paragraphLists[0][sharedCount])) sharedCount += 1;
  }
  return {
    paragraphs: paragraphLists[0]?.slice(0, sharedCount) ?? [],
    remaining: Object.fromEntries(questions.map((question, index) => [question.id, paragraphLists[index].slice(sharedCount)])),
  };
}

/** Preserve filtered/sorted order while visiting a linked page only once. */
export function getStudyPageNavigation(activeId: string, studyIds: string[]): { previousId?: string; nextId?: string } {
  if (!studyIds.includes(activeId)) return {};
  const pageKey = (id: string) => groupsByQuestion.get(id)?.id ?? id;
  const seen = new Set<string>();
  const pages: { key: string; firstQuestionId: string }[] = [];
  for (const id of studyIds) {
    const key = pageKey(id);
    if (seen.has(key)) continue;
    seen.add(key);
    pages.push({ key, firstQuestionId: id });
  }
  const index = pages.findIndex(page => page.key === pageKey(activeId));
  return {
    ...(index > 0 ? { previousId: pages[index - 1].firstQuestionId } : {}),
    ...(index >= 0 && index + 1 < pages.length ? { nextId: pages[index + 1].firstQuestionId } : {}),
  };
}
