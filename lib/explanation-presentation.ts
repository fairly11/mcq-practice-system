import { toDisplayText } from './question-presentation.ts';

export type Explanation = {
  overview: string;
  choices: { key: string; mark: string; text: string }[];
  points: string;
  modification: string;
  sourceHeader: string;
};

/** Reflow prose only; unlike the question helper, never strip option-like lines. */
export function getExplanationParagraphs(text: string): string[] {
  const paragraphs: string[] = [];
  let paragraph = '';
  const flush = () => { if (paragraph) paragraphs.push(paragraph); paragraph = ''; };
  for (const sourceLine of toDisplayText(text).split('\n')) {
    const line = sourceLine.trim();
    if (!line) { flush(); continue; }
    const separator = (/[A-Za-z0-9)]$/u.test(paragraph) || /\bNo\.$/u.test(paragraph)) && /^[A-Za-z0-9(]/u.test(line) ? ' ' : '';
    paragraph += (paragraph ? separator : '') + line;
    if (/[。！？.!?][」”’")）]?$/u.test(line) && !/\bNo\.$/u.test(line)) flush();
  }
  flush();
  return paragraphs;
}
