import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { Question } from '../lib/model';

const { getQuestionStem, toDisplayText, getQuestionParagraphs } =
  await import(new URL('../lib/question-presentation.ts', import.meta.url).href) as typeof import('../lib/question-presentation');
const { getQuestionInput } =
  await import(new URL('../lib/question-input.ts', import.meta.url).href) as typeof import('../lib/question-input');
const questions = JSON.parse(readFileSync(new URL('../data/questions.json', import.meta.url), 'utf8')) as Question[];
const question = (id: string) => questions.find(item => item.id === id)!;

test('all samples retain every passage when the stem and selectable choices are separated', () => {
  assert.equal(questions.length, 10);
  let choiceCount = 0;
  let numericCount = 0;
  for (const item of questions) {
    const input = getQuestionInput(item.questionText);
    const stem = getQuestionStem(item.questionText);
    assert.ok(stem.length > 0, item.id);
    if (input.kind === 'choice') {
      choiceCount += 1;
      const firstOption = item.questionText.match(/^a[ \t]+/m)!;
      assert.equal(stem, item.questionText.slice(0, firstOption.index).trim(), item.id);
      assert.doesNotMatch(stem, /^[a-e][ \t]+/m, item.id);
      const original = item.questionText.trim()
        .replace(/[ \t]*\n(?:[ \t]*\n)*(?=[a-e][ \t]+)/g, '\n')
        .replace(/^([a-e])[ \t]+/gm, '$1 ');
      const reconstructed = [stem, ...input.choices.map(choice => `${choice.key} ${choice.text}`)].join('\n');
      assert.equal(reconstructed, original, item.id);
      assert.equal(input.choices.length, item.id === 'Q005' ? 4 : 5);
    } else {
      numericCount += 1;
      assert.equal(input.kind, 'numeric', item.id);
      assert.equal(stem, item.questionText.trim(), item.id);
    }
  }
  assert.equal(choiceCount, 9);
  assert.equal(numericCount, 1);
});

test('sample metadata has unique IDs, reference labels and no required external assets', () => {
  assert.equal(new Set(questions.map(item => item.id)).size, questions.length);
  assert.deepEqual(questions.map(item => item.order), Array.from({ length: 10 }, (_, index) => index + 1));
  for (const item of questions) {
    assert.match(item.id, /^Q\d{3}$/);
    assert.ok(item.referencePages.length > 0);
    assert.deepEqual(item.questionAssets, []);
    assert.deepEqual(item.explanationAssets, []);
    assert.deepEqual(item.sourcePages, []);
  }
  assert.deepEqual(JSON.parse(readFileSync(new URL('../data/question-figures.json', import.meta.url), 'utf8')), {});
});

test('unknown and malformed choice structures preserve the entire text', () => {
  for (const source of [
    '', '  記述問題。\n続きを含む。  ', '本文\na 一つだけ',
    '本文\na 最初\nc 順番が飛んでいる',
    '本文\na 最初\nb 二番目\nc 三番目\nd 四番目\ne 五番目\na 重複',
  ]) assert.equal(getQuestionStem(source), source.trim());
});

test('wrapped stem and option lines remain intact before reflow', () => {
  const source = '  第一段落。\nTemperature\n20 C (open\nair)。\n\na ① ⽊の箱\n選択肢の続き\nb ②\nc γ線\nd 123\ne ⼈⼯衛星  ';
  assert.equal(getQuestionStem(source), '第一段落。\nTemperature\n20 C (open\nair)。');
  assert.equal(getQuestionInput(source).choices[0].text, '① ⽊の箱\n選択肢の続き');
});

test('numeric samples retain their decimal slots and rounding instructions', () => {
  const source = question('Q004').questionText;
  assert.equal(getQuestionStem(source), source);
  assert.match(getQuestionStem(source), /小数第3位を四捨五入/);
  assert.match(getQuestionStem(source), /解答：①\.②③$/);
});

test('inline numbers and table text survive rendering', () => {
  const source = '下線部①②③④⑤を確認する。\n[表]\n項目A：2個。\n項目B：3個。\na 5個\nb 6個';
  const stem = getQuestionStem(source);
  assert.match(stem, /①②③④⑤/);
  assert.match(stem, /\[表\]\n項目A：2個。\n項目B：3個。/);
  assert.doesNotMatch(stem, /a 5個/);
});

test('display normalization changes only encoded radicals and Latin ligatures', () => {
  assert.equal(toDisplayText('⽊、⼈、⽇、⽉、ﬁ、ﬂ、ﬃ'), '木、人、日、月、fi、fl、ffi');
  const symbols = '①②③ ⅠⅡⅢ ²³ ℃ ℓ Ａ１．２＋－ αβγ μ − × ÷ ≤ ≥\n①.②③\u00a0kg';
  assert.equal(toDisplayText(symbols), symbols);
  assert.equal(toDisplayText('  ⽊\n材\t①  '), '  木\n材\t①  ');
});

test('presentation does not add solutions or mutate the catalogue', () => {
  const before = JSON.stringify(questions);
  for (const item of questions) {
    const rendered = toDisplayText(getQuestionStem(item.questionText));
    assert.doesNotMatch(rendered, /【解説】|【ポイント】/);
    assert.equal(rendered, getQuestionStem(item.questionText).replace(/[\u2e80-\u2fdf\ufb00-\ufb06]/g,
      character => character.normalize('NFKC')), item.id);
  }
  assert.equal(JSON.stringify(questions), before);
});

test('paragraph reflow preserves all non-whitespace sample content', () => {
  for (const item of questions) {
    const paragraphs = getQuestionParagraphs(item.questionText);
    assert.ok(paragraphs.length > 0, item.id);
    assert.ok(paragraphs.every(paragraph => paragraph.length > 0 && !/[\r\n]/.test(paragraph)), item.id);
    assert.equal(paragraphs.join('').replace(/\s/gu, ''), toDisplayText(getQuestionStem(item.questionText)).replace(/\s/gu, ''), item.id);
  }
});

test('reflow joins hyphenated compounds and English words without losing sentence groups', () => {
  assert.deepEqual(getQuestionParagraphs('A well-\nknown author wrote a short\nstory.\nWhich title fits best?'), [
    'A well-known author wrote a short story.', 'Which title fits best?',
  ]);
  assert.deepEqual(getQuestionParagraphs('The box contains red\nballs. It also contains\nblue balls.\nHow many balls are there?'), [
    'The box contains red balls. It also contains blue balls.', 'How many balls are there?',
  ]);
});

test('measurement labels and English words receive spaces at former line breaks', () => {
  assert.deepEqual(getQuestionParagraphs('重さは\n120 kg。\nTemperature\n20 C (open\nair)。'), ['重さは120 kg。', 'Temperature 20 C (open air)。']);
});

test('figure-number abbreviations stay attached to the following number', () => {
  for (const number of ['2', '7B', '12']) {
    const paragraphs = getQuestionParagraphs(`図No.\n${number}を参照する。\nどれが正しいか。`);
    assert.ok(paragraphs.some(paragraph => paragraph.includes(`No. ${number}`)));
    assert.ok(paragraphs.every(paragraph => !paragraph.endsWith('No.')));
  }
});

test('table rows remain separate paragraphs', () => {
  assert.deepEqual(getQuestionParagraphs('資料\n[表]\n項目A：2個。\n項目B：3個。\n合計を求める。'), [
    '資料', '[表]', '項目A：2個。', '項目B：3個。', '合計を求める。',
  ]);
});

test('numeric answer templates remain separate from rounding instructions', () => {
  const paragraphs = getQuestionParagraphs(question('Q004').questionText);
  assert.equal(paragraphs.at(-1), '解答：①.②③');
  assert.match(paragraphs.at(-2)!, /小数第3位を四捨五入して小数第2位まで求めよ。$/);
});

test('named sections start new paragraphs even without preceding sentence stops', () => {
  assert.deepEqual(getQuestionParagraphs('導入\n条件：箱に赤い\n玉が3個\n資料：表を参照\n設問：合計を求める\n解答：①②'), [
    '導入', '条件：箱に赤い玉が3個', '資料：表を参照', '設問：合計を求める', '解答：①②',
  ]);
});
