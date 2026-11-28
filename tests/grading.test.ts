import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const { gradeAnswer, getExpectedAnswer } =
  await import(new URL('../lib/grading.ts', import.meta.url).href) as typeof import('../lib/grading');
const { getQuestionInput } =
  await import(new URL('../lib/question-input.ts', import.meta.url).href) as typeof import('../lib/question-input');
type SourceQuestion = { id: string; questionText: string; answer: string };
const questions = JSON.parse(readFileSync(new URL('../data/questions.json', import.meta.url), 'utf8')) as SourceQuestion[];
const question = (id: string) => questions.find(item => item.id === id)!;
const expectedAnswers: Record<string, string> = {
  Q001: 'e', Q002: 'c,d', Q003: 'a,c,e', Q004: '0.38', Q005: 'c',
  Q006: 'b', Q007: 'c', Q008: 'b', Q009: 'c', Q010: 'a',
};
const integerQuestion = { id: 'integer-example', questionText: '12×3を求めよ。\n解答：①②', answer: '36' };

test('all ten original samples accept the independently specified expected answers', () => {
  assert.equal(questions.length, 10);
  assert.deepEqual(questions.map(item => item.id), Object.keys(expectedAnswers));
  for (const item of questions) {
    const expected = expectedAnswers[item.id];
    assert.equal(getExpectedAnswer(item), expected, item.id);
    assert.deepEqual(gradeAnswer(item, expected), {
      status: 'graded', correct: true, rating: '⚪︎', answer: expected, expectedAnswer: expected,
    }, item.id);
  }
});

test('every choice question rejects a different valid selection without partial credit', () => {
  for (const item of questions) {
    const input = getQuestionInput(item.questionText);
    if (input.kind !== 'choice') continue;
    const keys = item.answer.split(',');
    const replacement = input.choices.find(choice => !keys.includes(choice.key))!.key;
    const wrong = [replacement, ...keys.slice(1)].sort().join(',');
    const result = gradeAnswer(item, wrong);
    assert.equal(result.status, 'graded', item.id);
    if (result.status === 'graded') {
      assert.equal(result.correct, false, item.id);
      assert.equal(result.rating, '×', item.id);
    }
  }
});

test('multiple selections ignore order and normalize case and width', () => {
  for (const item of questions.filter(item => item.answer.includes(','))) {
    const result = gradeAnswer(item, item.answer.split(',').reverse().join(', '));
    assert.equal(result.status, 'graded', item.id);
    if (result.status === 'graded') {
      assert.equal(result.correct, true, item.id);
      assert.equal(result.answer, item.answer, item.id);
    }
  }
  assert.deepEqual(gradeAnswer(question('Q002'), ' Ｄ，Ｃ '), {
    status: 'graded', correct: true, rating: '⚪︎', answer: 'c,d', expectedAnswer: 'c,d',
  });
});

test('empty, incomplete, duplicate, extra and unknown selections cannot be submitted', () => {
  for (const value of ['', '　 ', 'c', 'c,c', 'c,d,e', 'c,z', 'cd', 'c d', 'c,', ',c,d', 'c;d']) {
    assert.equal(gradeAnswer(question('Q002'), value).status, 'invalid', value);
  }
  for (const value of ['', 'a,e', 'z']) assert.equal(gradeAnswer(question('Q001'), value).status, 'invalid', value);
  assert.equal(gradeAnswer(question('Q005'), 'e').status, 'invalid');
  assert.equal(gradeAnswer(question('Q003'), 'a,c').status, 'invalid');
});

test('numeric keys restore the decimal slot rather than accepting an integer with the same digits', () => {
  assert.equal(question('Q004').answer, '038');
  assert.equal(getExpectedAnswer(question('Q004')), '0.38');
  assert.deepEqual(gradeAnswer(question('Q004'), '038'), {
    status: 'graded', correct: false, rating: '×', answer: '38', expectedAnswer: '0.38',
  });
});

test('equivalent decimals and integers accept full width, leading zeros and trailing zeros', () => {
  for (const [item, values, expected] of [
    [question('Q004'), ['０．３８', ' 0.3800 ', '.38', '+0.38', '00.380'], '0.38'],
    [integerQuestion, ['３６', '36.00', '036', '+36', '36.'], '36'],
  ] as const) {
    for (const value of values) {
      const result = gradeAnswer(item, value);
      assert.equal(result.status, 'graded', value);
      if (result.status === 'graded') {
        assert.equal(result.correct, true, value);
        assert.equal(result.answer, expected);
      }
    }
  }
});

test('numeric grading requires the requested rounded value without floating point tolerance', () => {
  for (const [item, values] of [
    [question('Q004'), ['0.375', '0.37999999999999999999', '0.38000000000000000001', '38', '-0.38']],
    [integerQuestion, ['35.9', '36.1', '38']],
  ] as const) {
    for (const value of values) {
      const result = gradeAnswer(item, value);
      assert.equal(result.status, 'graded', value);
      if (result.status === 'graded') assert.equal(result.correct, false, value);
    }
  }
});

test('malformed numeric input is invalid instead of counted as an incorrect attempt', () => {
  for (const value of ['', '　', '.', '-', 'NaN', 'Infinity', '3.8e-1', '0x26', '0.38 kg', '0,38', '0 .38', '0/38', '③⑧', '1'.repeat(201)]) {
    assert.equal(gradeAnswer(question('Q004'), value).status, 'invalid', value);
  }
});

test('unknown question structures and incompatible answer keys fail closed', () => {
  const invalidQuestions = [
    { id: 'unknown', questionText: '自由記述問題', answer: 'test' },
    { id: 'unknown', questionText: '数値を求めよ。\n解答：自由記入', answer: '123' },
    { id: 'unknown', questionText: '数値を求めよ。\n解答：①③', answer: '12' },
    { id: 'unknown', questionText: '数値を求めよ。\n解答：①②\n解答：①②', answer: '12' },
    { ...question('Q004'), answer: '38' }, { ...question('Q004'), answer: 'bad' },
    { ...question('Q002'), answer: 'c' }, { ...question('Q002'), answer: 'c,c' },
    { ...question('Q002'), answer: 'c,z' }, { ...question('Q005'), answer: 'e' },
  ];
  for (const item of invalidQuestions) assert.equal(gradeAnswer(item, '12').status, 'invalid', item.questionText);
});

test('grading never mutates the question data', () => {
  const item = Object.freeze({ ...question('Q004') });
  const before = JSON.stringify(item);
  gradeAnswer(item, '０．３８');
  getExpectedAnswer(item);
  assert.equal(JSON.stringify(item), before);
});
