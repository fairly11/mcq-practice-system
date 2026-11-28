import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { Question } from '../lib/model.ts';
import { getLinkedQuestions, getSharedCase, getStudyPageNavigation } from '../lib/linked-questions.ts';
import { getQuestionParagraphs } from '../lib/question-presentation.ts';

const questions = JSON.parse(readFileSync(new URL('../data/questions.json', import.meta.url), 'utf8')) as Question[];
const groups = JSON.parse(readFileSync(new URL('../data/linked-question-groups.json', import.meta.url), 'utf8')) as {
  id: string; questionIds: string[]; sourcePages: number[];
}[];
const byId = new Map(questions.map(question => [question.id, question]));
const expectedGroups = [['Q006', 'Q007'], ['Q008', 'Q009', 'Q010']];

test('the sample index contains one pair and one triple with five unique members', () => {
  assert.deepEqual(groups.map(group => group.questionIds), expectedGroups);
  assert.equal(groups.length, 2);
  const ids = groups.flatMap(group => group.questionIds);
  assert.equal(ids.length, 5);
  assert.equal(new Set(ids).size, 5);
  for (const group of groups) {
    assert.ok(group.questionIds.every(id => byId.has(id)), group.id);
    const pages = [...new Set(group.questionIds.flatMap(id => byId.get(id)!.sourcePages))].sort((a, b) => a - b);
    assert.deepEqual(group.sourcePages, pages, group.id);
  }
});

test('any linked member opens the whole group in source order', () => {
  const reversedCatalogue = [...questions].reverse();
  for (const group of groups) for (const id of group.questionIds) {
    assert.deepEqual(getLinkedQuestions(id, reversedCatalogue).map(question => question.id), group.questionIds, id);
  }
  assert.deepEqual(getLinkedQuestions('Q001', questions).map(question => question.id), ['Q001']);
  assert.deepEqual(getLinkedQuestions('unknown', questions), []);
  assert.deepEqual(getLinkedQuestions('Q009', [byId.get('Q009')!]), [byId.get('Q009')!]);
});

test('shared paragraphs and individual remainders reconstruct every linked question exactly', () => {
  for (const group of groups) {
    const members = getLinkedQuestions(group.questionIds[0], questions);
    const shared = getSharedCase(members);
    assert.equal(shared.paragraphs.length, 2);
    for (const member of members) {
      assert.deepEqual([...shared.paragraphs, ...shared.remaining[member.id]], getQuestionParagraphs(member.questionText), member.id);
      assert.ok(shared.remaining[member.id].length > 0, `${member.id}: its prompt must remain visible`);
    }
  }
});

test('new events and different quantities stay in the question where they appear', () => {
  const books = getSharedCase(getLinkedQuestions('Q006', questions));
  assert.doesNotMatch(books.paragraphs.join('\n'), /借りた/);
  assert.match(books.remaining.Q007.join('\n'), /青い本を2冊借りた/);
  assert.doesNotMatch(books.remaining.Q006.join('\n'), /借りた/);
  const shop = getSharedCase(getLinkedQuestions('Q009', questions));
  assert.doesNotMatch(shop.paragraphs.join('\n'), /300円/);
  assert.match(shop.remaining.Q010.join('\n'), /300円払った/);
  assert.match(shop.remaining.Q008.join('\n'), /鉛筆2本/);
  assert.match(shop.remaining.Q009.join('\n'), /ノート1冊と鉛筆1本/);
});

test('similar but different punctuation, quantities and paragraph boundaries are not shared', () => {
  const base = byId.get('Q001')!;
  for (const [left, right] of [
    ['箱に3個ある。', '箱に4個ある。'],
    ['温度は20 ℃。', '温度は20℃。'],
    ['共通の説明\n\n追加の条件', '共通の説明\n追加の条件'],
  ]) {
    const shared = getSharedCase([{ ...base, id: 'left', questionText: left }, { ...base, id: 'right', questionText: right }]);
    assert.deepEqual(shared.paragraphs, []);
    assert.deepEqual(shared.remaining.left, getQuestionParagraphs(left));
    assert.deepEqual(shared.remaining.right, getQuestionParagraphs(right));
  }
});

test('single and empty selections remain intact and the catalogue is not mutated', () => {
  const before = JSON.stringify(questions);
  assert.deepEqual(getSharedCase([]), { paragraphs: [], remaining: {} });
  const single = byId.get('Q001')!;
  assert.deepEqual(getSharedCase([single]), { paragraphs: [], remaining: { Q001: getQuestionParagraphs(single.questionText) } });
  for (const group of groups) getSharedCase(getLinkedQuestions(group.questionIds[0], questions));
  assert.equal(JSON.stringify(questions), before);
});

test('page navigation skips all members of the current group', () => {
  const ids = questions.map(question => question.id);
  for (const id of ['Q006', 'Q007']) assert.deepEqual(getStudyPageNavigation(id, ids), { previousId: 'Q005', nextId: 'Q008' });
  for (const id of ['Q008', 'Q009', 'Q010']) assert.deepEqual(getStudyPageNavigation(id, ids), { previousId: 'Q006' });
  assert.deepEqual(getStudyPageNavigation('Q001', ids), { nextId: 'Q002' });
});

test('filtered groups do not navigate to questions excluded from the study sequence', () => {
  assert.deepEqual(getStudyPageNavigation('Q007', ['Q007']), {});
  assert.deepEqual(getStudyPageNavigation('Q009', ['Q010', 'Q009']), {});
  assert.deepEqual(getStudyPageNavigation('Q009', ['Q003', 'Q009', 'Q004']), { previousId: 'Q003', nextId: 'Q004' });
  assert.deepEqual(getStudyPageNavigation('Q008', ['Q009']), {});
  assert.deepEqual(getStudyPageNavigation('unknown', []), {});
});

test('nonadjacent members from a custom sort still visit each linked page only once', () => {
  const sorted = ['Q009', 'Q005', 'Q008', 'Q007', 'Q001', 'Q010', 'Q006'];
  for (const id of ['Q008', 'Q009', 'Q010']) assert.deepEqual(getStudyPageNavigation(id, sorted), { nextId: 'Q005' });
  assert.deepEqual(getStudyPageNavigation('Q005', sorted), { previousId: 'Q009', nextId: 'Q007' });
  for (const id of ['Q006', 'Q007']) assert.deepEqual(getStudyPageNavigation(id, sorted), { previousId: 'Q005', nextId: 'Q001' });
  assert.deepEqual(getStudyPageNavigation('Q001', sorted), { previousId: 'Q007' });
  assert.deepEqual(sorted, ['Q009', 'Q005', 'Q008', 'Q007', 'Q001', 'Q010', 'Q006']);
});
