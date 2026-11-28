import type { PageAsset, Question } from '../lib/model';
import { getQuestionParagraphs } from '../lib/question-presentation';
import figureIndex from '../data/question-figures.json';
import './question-content.css';

const figuresByQuestion: Record<string, PageAsset[]> = figureIndex;

export default function QuestionContent({ question, paragraphs }: { question: Question; paragraphs?: string[] }) {
  const figures = figuresByQuestion[question.id] ?? [];
  return <div className="question-content">
    <div className="question-text" aria-label="問題文">{(paragraphs ?? getQuestionParagraphs(question.questionText)).map((paragraph, index) => <p key={index}>{paragraph}</p>)}</div>
    {figures.length > 0 && <div className="question-figures" aria-label="問題の図・写真">
      {figures.map((asset, index) => <figure key={asset.src}>
        <a href={asset.src} target="_blank" rel="noreferrer" aria-label={`${question.id}の図・写真${index + 1}を拡大`}>
          <img src={asset.src} width={asset.width} height={asset.height} alt={`${question.id}の図・写真${index + 1}`} />
        </a>
        <figcaption><a href={asset.src} target="_blank" rel="noreferrer">図・写真を拡大</a></figcaption>
      </figure>)}
    </div>}
  </div>;
}
