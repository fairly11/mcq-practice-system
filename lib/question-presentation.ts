import { getQuestionInput } from './question-input.ts';

/** Options have their own selectable controls; keep the complete stem above them. */
export function getQuestionStem(questionText: string): string {
  if (getQuestionInput(questionText).kind !== 'choice') return questionText.trim();
  const firstChoice = /^a[ \t]+/m.exec(questionText);
  return questionText.slice(0, firstChoice!.index).trim();
}

/** Repair PDF font encodings without changing circled numbers, powers or units. */
export function toDisplayText(text: string): string {
  return text.replace(/[\u2e80-\u2fdf\ufb00-\ufb06]/gu, character => character.normalize('NFKC'));
}

/** Unwrap PDF-width lines; preserve sentence boundaries and named sections. */
export function getQuestionParagraphs(questionText: string): string[] {
  const lines = toDisplayText(getQuestionStem(questionText)).split('\n');
  const paragraphs: string[] = [];
  let paragraph = '';
  const flush = () => { if (paragraph) paragraphs.push(paragraph); paragraph = ''; };
  for (const sourceLine of lines) {
    const line = sourceLine.trim();
    if (!line) { flush(); continue; }
    if (/^[^：:]{1,20}[：:]|^【[^】]+】|^\[表\]/u.test(line)) flush();
    // Preserve spaces between wrapped Latin words and measurements, while
    // retaining explicit hyphens in compound words.
    const separator = (/[A-Za-z0-9)]$/u.test(paragraph) || /\bNo\.$/u.test(paragraph)) && /^[A-Za-z0-9(]/u.test(line) ? ' ' : '';
    paragraph += (paragraph ? separator : '') + line;
    // The abbreviation "No." can wrap immediately before a figure number.
    if (/[。！？.!?][」”’")）]?$/u.test(line) && !/\bNo\.$/u.test(line)) flush();
  }
  flush();
  return paragraphs;
}
