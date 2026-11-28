import type { Question } from './model.ts';
import { getQuestionInput } from './question-input.ts';

type GradableQuestion = Pick<Question, 'id' | 'questionText' | 'answer'>;

export type GradeResult = {
  status: 'graded';
  correct: boolean;
  rating: '⚪︎' | '×';
  answer: string;
  expectedAnswer: string;
} | { status: 'invalid'; message: string };

function normalizeWidth(value: string): string {
  return value.replace(/[！-～]/g, character => String.fromCharCode(character.charCodeAt(0) - 0xfee0)).trim();
}

/** Compare decimal values without floating-point rounding or a tolerance. */
function canonicalDecimal(value: string): string | null {
  const normalized = normalizeWidth(value);
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(normalized)) return null;
  const negative = normalized.startsWith('-');
  const unsigned = normalized.replace(/^[+-]/, '');
  const [whole, fraction = ''] = unsigned.split('.');
  const integer = whole.replace(/^0+/, '') || '0';
  const decimal = fraction.replace(/0+$/, '');
  const magnitude = decimal ? `${integer}.${decimal}` : integer;
  return negative && magnitude !== '0' ? `-${magnitude}` : magnitude;
}

function numericExpectedAnswer(question: GradableQuestion): string | null {
  // Digit-slot answer keys omit the decimal point printed in the template.
  // For example, ①.②③ and 125 represent 1.25, not 125.
  const answerLines = question.questionText.split(/\r?\n/).filter(line => /^解答[：:]/.test(line));
  if (answerLines.length !== 1) return null;
  const template = answerLines[0].match(/^解答[：:][ \t　]*([①-⑨]+(?:[.．][①-⑨]+)?)(?:[ \t　]+.*)?$/)?.[1];
  if (!template) return null;
  const slots = [...template].filter(character => /[①-⑨]/.test(character));
  if (slots.some((slot, index) => slot.charCodeAt(0) !== '①'.charCodeAt(0) + index)) return null;
  const raw = normalizeWidth(question.answer);
  if (!/^\d+$/.test(raw) || raw.length !== slots.length) return null;
  const decimalAt = template.search(/[.．]/);
  const displayed = decimalAt < 0 ? raw : `${raw.slice(0, decimalAt)}.${raw.slice(decimalAt)}`;
  return canonicalDecimal(displayed);
}

function canonicalChoices(value: string, selectionCount: number, validKeys: Set<string>): string | null {
  const normalized = normalizeWidth(value).toLowerCase();
  if (!normalized) return null;
  const selected = normalized.split(',').map(key => key.trim());
  if (selected.length !== selectionCount || new Set(selected).size !== selected.length ||
      selected.some(key => !validKeys.has(key))) return null;
  return selected.sort().join(',');
}

/** The answer key is used only for grading or the revealed explanation. */
export function getExpectedAnswer(question: GradableQuestion): string {
  const input = getQuestionInput(question.questionText);
  return input.kind === 'numeric' ? numericExpectedAnswer(question) ?? question.answer : question.answer;
}

export function gradeAnswer(question: GradableQuestion, selectedAnswer: string): GradeResult {
  if (!selectedAnswer.trim()) return { status: 'invalid', message: '解答を入力してください。' };
  if (selectedAnswer.length > 200) return { status: 'invalid', message: '解答は200文字以内で入力してください。' };

  const input = getQuestionInput(question.questionText);
  let answer: string;
  let expectedAnswer: string;

  if (input.kind === 'choice') {
    const validKeys = new Set(input.choices.map(choice => choice.key));
    const expected = canonicalChoices(question.answer, input.selectionCount, validKeys);
    if (expected === null) return { status: 'invalid', message: '正答の形式を確認できないため、自動判定できません。' };
    const selected = canonicalChoices(selectedAnswer, input.selectionCount, validKeys);
    if (selected === null) return { status: 'invalid', message: `選択肢を${input.selectionCount}つ選んでください。` };
    answer = selected;
    expectedAnswer = expected;
  } else if (input.kind === 'numeric') {
    const expected = numericExpectedAnswer(question);
    if (expected === null) return { status: 'invalid', message: '正答の数値形式を確認できないため、自動判定できません。' };
    const selected = canonicalDecimal(selectedAnswer);
    if (selected === null) return { status: 'invalid', message: '解答は数値で入力してください（単位は不要です）。' };
    answer = selected;
    expectedAnswer = expected;
  } else {
    return { status: 'invalid', message: 'この問題形式は自動判定に対応していません。' };
  }

  const correct = answer === expectedAnswer;
  return { status: 'graded', correct, rating: correct ? '⚪︎' : '×', answer, expectedAnswer };
}
