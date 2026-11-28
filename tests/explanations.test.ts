import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { Explanation } from '../lib/explanation-presentation';
import type { Question } from '../lib/model';

const { getExplanationParagraphs } = await import(new URL('../lib/explanation-presentation.ts', import.meta.url).href) as typeof import('../lib/explanation-presentation');
const { toDisplayText } = await import(new URL('../lib/question-presentation.ts', import.meta.url).href) as typeof import('../lib/question-presentation');
const { getQuestionInput } = await import(new URL('../lib/question-input.ts', import.meta.url).href) as typeof import('../lib/question-input');
const explanations = JSON.parse(readFileSync(new URL('../data/explanations.json', import.meta.url), 'utf8')) as Record<string, Explanation>;
const questions = JSON.parse(readFileSync(new URL('../data/questions.json', import.meta.url), 'utf8')) as Question[];

test('every sample includes an explanation, a point and reasons matching its selectable options', () => {
  assert.deepEqual(Object.keys(explanations), questions.map(question => question.id));
  assert.equal(questions.length, 10);
  let choiceReasons = 0;
  const numericIds: string[] = [];
  for (const question of questions) {
    const item = explanations[question.id];
    assert.ok(item.overview.trim(), question.id);
    assert.ok(item.points.trim(), question.id);
    assert.equal(typeof item.modification, 'string');
    assert.equal(typeof item.sourceHeader, 'string');
    const input = getQuestionInput(question.questionText);
    assert.deepEqual(item.choices.map(choice => choice.key), input.choices.map(choice => choice.key), question.id);
    if (item.choices.length) {
      assert.equal(item.choices.filter(choice => choice.mark === '○').map(choice => choice.key).join(','), question.answer, question.id);
      for (const choice of item.choices) {
        assert.ok(choice.text.trim(), question.id);
        assert.ok(['○', '×'].includes(choice.mark), question.id);
      }
      choiceReasons += item.choices.length;
    } else numericIds.push(question.id);
  }
  assert.equal(choiceReasons, 44);
  assert.deepEqual(numericIds, ['Q004']);
});

test('reflow preserves explanation text except display normalization and whitespace', () => {
  const before = JSON.stringify(explanations);
  for (const [id, item] of Object.entries(explanations)) {
    for (const text of [item.overview, ...item.choices.map(choice => choice.text), item.points, item.modification]) {
      assert.equal(getExplanationParagraphs(text).join('').replace(/\s/g, ''), toDisplayText(text).replace(/\s/g, ''), id);
    }
  }
  assert.equal(JSON.stringify(explanations), before);
});

test('explanation formatting preserves lines that resemble answer options', () => {
  const text = '説明。\na ○ 理由A。\nb × 理由B。\nc × 理由C。\nd × 理由D。\ne × 理由E。\n【ポイント】①とm²を保持。';
  assert.equal(getExplanationParagraphs(text).join('\n'), text);
});

test('numeric explanations retain calculations, decimal places and rounding instructions', () => {
  assert.match(getExplanationParagraphs(explanations.Q004.overview).join(' '), /3÷8＝0\.375/);
  assert.match(getExplanationParagraphs(explanations.Q004.overview).join(' '), /0\.38/);
  assert.match(getExplanationParagraphs(explanations.Q004.points).join(' '), /小数第3位で四捨五入/);
  assert.match(getExplanationParagraphs(explanations.Q010.overview).join(' '), /300－240＝60円/);
});

test('wrapped English compounds and measurement words keep their boundaries', () => {
  assert.deepEqual(getExplanationParagraphs('A well-\nknown example uses two\nboxes.'), ['A well-known example uses two boxes.']);
  assert.deepEqual(getExplanationParagraphs('Temperature\n20 C (open\nair)。'), ['Temperature 20 C (open air)。']);
});
