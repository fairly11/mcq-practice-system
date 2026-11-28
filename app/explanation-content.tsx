import explanations from '../data/explanations.json';
import { getExplanationParagraphs } from '../lib/explanation-presentation';
import type { Explanation } from '../lib/explanation-presentation';
import './explanation-content.css';

const explanationsByQuestion: Record<string, Explanation> = explanations;

function Prose({ text }: { text: string }) {
  return <>{getExplanationParagraphs(text).map((paragraph, index) => <p key={index}>{paragraph}</p>)}</>;
}

export default function ExplanationContent({ questionId }: { questionId: string }) {
  const explanation = explanationsByQuestion[questionId];
  if (!explanation) return <p className="explanation-missing">解説を読み込めませんでした。問題データを確認してください。</p>;
  return <div className="explanation-text-content">
    <section className="explanation-overview" aria-label="解説本文">
      <h3>解説</h3><Prose text={explanation.overview} />
    </section>
    {explanation.choices.length > 0 && <section className="explanation-options" aria-label="選択肢別の解説">
      <h3>選択肢別の解説</h3>
      <ol>{explanation.choices.map(choice => <li key={choice.key} className={choice.mark === '○' ? 'option-reason-correct' : ''}>
        <span className="explanation-choice-key">{choice.key}</span>
        <span className="explanation-choice-mark" aria-label={choice.mark === '○' ? '正しい選択肢' : '誤った選択肢'}>{choice.mark}</span>
        <div className="explanation-choice-prose"><Prose text={choice.text} /></div>
      </li>)}</ol>
    </section>}
    <section className="explanation-points" aria-label="ポイント">
      <h3>ポイント</h3><Prose text={explanation.points} />
    </section>
    {(explanation.modification || explanation.sourceHeader) && <section className="explanation-modification" aria-label="補足">
      {explanation.modification && <><h3>補足</h3><Prose text={explanation.modification} /></>}
      {explanation.sourceHeader && <p className="explanation-source">参照情報：{explanation.sourceHeader}</p>}
    </section>}
  </div>;
}
