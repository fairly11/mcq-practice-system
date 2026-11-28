import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const { getQuestionInput, toggleChoice, isIncompleteSelection } =
  await import(new URL('../lib/question-input.ts', import.meta.url).href) as typeof import('../lib/question-input');
type SourceQuestion = { id: string; questionText: string; answer: string };
const questions = JSON.parse(readFileSync(new URL('../data/questions.json', import.meta.url), 'utf8')) as SourceQuestion[];
const fixture = (instruction = '', count = 5) => `設問。${instruction}\n` +
  ['a', 'b', 'c', 'd', 'e'].slice(0, count).map(key => `${key} 選択肢${key.toUpperCase()}`).join('\n');

test('all samples have complete controls matching the requested answer count', () => {
  assert.equal(questions.length, 10);
  const counts = { single: 0, double: 0, triple: 0, numeric: 0 };
  const numericIds: string[] = [];
  for (const question of questions) {
    const input = getQuestionInput(question.questionText);
    if (input.kind === 'numeric') {
      counts.numeric += 1;
      numericIds.push(question.id);
      assert.deepEqual(input.choices, [], question.id);
      assert.match(question.answer, /^\d+$/, question.id);
      continue;
    }
    assert.equal(input.kind, 'choice', question.id);
    assert.deepEqual(input.choices.map(choice => choice.key), question.id === 'Q005' ? ['a', 'b', 'c', 'd'] : ['a', 'b', 'c', 'd', 'e']);
    assert.ok(input.choices.every(choice => choice.text.length > 0), question.id);
    assert.equal(input.selectionCount, question.answer.split(',').length, question.id);
    assert.equal(isIncompleteSelection(question.answer, input), false, question.id);
    if (input.selectionCount === 1) counts.single += 1;
    else if (input.selectionCount === 2) counts.double += 1;
    else if (input.selectionCount === 3) counts.triple += 1;
    else assert.fail(`${question.id}: unexpected selection count`);
  }
  assert.deepEqual(counts, { single: 7, double: 1, triple: 1, numeric: 1 });
  assert.deepEqual(numericIds, ['Q004']);
});

test('two through five contiguous options are recognized without using the answer key', () => {
  for (const count of [2, 3, 4, 5]) {
    const input = getQuestionInput(fixture('', count));
    assert.equal(input.kind, 'choice');
    assert.equal(input.choices.length, count);
    assert.equal(input.selectionCount, 1);
    assert.equal(getQuestionInput(fixture(`${count}つ選べ。`, count)).selectionCount, count);
  }
});

test('option text preserves symbols and wrapped lines', () => {
  const input = getQuestionInput('本文。２つ選べ。\na ① ⽊の箱\n選択肢の続き\nb ②\nc γ線\nd 123\ne ⼈⼯衛星');
  assert.equal(input.selectionCount, 2);
  assert.deepEqual(input.choices[0], { key: 'a', text: '① ⽊の箱\n選択肢の続き' });
  assert.deepEqual(input.choices[1], { key: 'b', text: '②' });
  assert.deepEqual(input.choices[4], { key: 'e', text: '⼈⼯衛星' });
});

test('missing, repeated, noncontiguous or oversized options fall back without dropping text', () => {
  for (const text of [
    '', '自由に記述せよ。', '本文\na 一つだけ', '本文\na 最初\nc 飛んでいる',
    '本文\nb 最初\nc 二番目', fixture() + '\na 重複', fixture() + '\nf 六番目',
    '本文\na 1\nb 2\nc 3\nd 4\ne ', fixture('3つ選べ。', 2),
  ]) assert.deepEqual(getQuestionInput(text), { kind: 'text', choices: [], selectionCount: 0 });
});

test('numeric controls come from the printed template', () => {
  const question = questions.find(item => item.id === 'Q004')!;
  assert.match(question.questionText, /①\.②③/);
  assert.deepEqual(getQuestionInput(question.questionText), { kind: 'numeric', choices: [], selectionCount: 0 });
  assert.equal(getQuestionInput('値を求めよ。\n解答:①②').kind, 'numeric');
});

test('single choice replaces the prior selection', () => {
  assert.equal(toggleChoice('', 'b', 1), 'b');
  assert.equal(toggleChoice('b', 'e', 1), 'e');
  assert.equal(toggleChoice('e', 'e', 1), 'e');
});

test('two selections toggle and cap additions while keeping natural order', () => {
  const first = toggleChoice('', 'd', 2);
  const second = toggleChoice(first, 'b', 2);
  assert.equal(first, 'd');
  assert.equal(second, 'b,d');
  assert.equal(toggleChoice(second, 'e', 2), 'b,d');
  assert.equal(toggleChoice(second, 'b', 2), 'd');
  assert.equal(toggleChoice('d', 'd', 2), '');
});

test('three selections permit replacing a removed choice without exceeding the limit', () => {
  let selected = '';
  for (const key of ['e', 'a', 'c']) selected = toggleChoice(selected, key, 3);
  assert.equal(selected, 'a,c,e');
  assert.equal(toggleChoice(selected, 'b', 3), 'a,c,e');
  selected = toggleChoice(selected, 'c', 3);
  assert.equal(toggleChoice(selected, 'b', 3), 'a,b,e');
});

test('blank selections allow explanation-only use while partial selections are identified', () => {
  for (const count of [1, 2, 3]) {
    const input = getQuestionInput(fixture(count > 1 ? `${count}つ選べ。` : ''));
    assert.equal(isIncompleteSelection('', input), false);
    assert.equal(isIncompleteSelection('   ', input), false);
    assert.equal(isIncompleteSelection('a', input), count !== 1);
    assert.equal(isIncompleteSelection('a,b', input), count !== 2);
    assert.equal(isIncompleteSelection('a,b,c', input), count !== 3);
  }
});

test('duplicate or unknown choice keys are incomplete', () => {
  const input = getQuestionInput(fixture('2つ選べ。', 4));
  for (const value of ['a,a', 'a,z', 'a,', 'a,e']) assert.equal(isIncompleteSelection(value, input), true);
  assert.equal(toggleChoice('a', 'z', 2), 'a');
});

test('numeric and text answers do not use choice counts', () => {
  for (const input of [getQuestionInput('値を求めよ。\n解答：①②'), getQuestionInput('記述せよ。')]) {
    for (const value of ['', '0.38', '自由記述']) assert.equal(isIncompleteSelection(value, input), false);
  }
});
