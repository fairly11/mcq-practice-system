"use client";

import { useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { BookOpen, Check, CloudCheck, History, Plus } from "lucide-react";
import type { Attempt, Question, Rating } from "../lib/model";
import { compareAttempts } from "../lib/attempt-merge";
import { gradeAnswer, getExpectedAnswer } from "../lib/grading";
import { getQuestionInput } from "../lib/question-input";
import AnswerPicker from "./answer-picker";
import QuestionContent from "./question-content";
import ExplanationContent from "./explanation-content";
import { RatingBadge, RatingChangeHistory, RatingEditor, formatDate } from "./practice-rating";
import type { PendingAttempt } from "./study-question";

type Props = {
  questions: Question[];
  sharedCase: { paragraphs: string[]; remaining: Record<string, string[]> };
  attempts: Attempt[];
  loaded: boolean;
  onQueueBatch: (items: PendingAttempt[]) => boolean;
  ratingBusy: (attemptId: string) => boolean;
  onRatingChange: (attempt: Attempt, rating: Rating) => void;
  bottomNavigation?: ReactNode;
};

const SUBMIT_LABEL = "解答を確認して記録";

/** One linked practice has one submission, while retaining per-question history. */
export default function LinkedStudy({ questions, sharedCase, attempts, loaded, onQueueBatch, ratingBusy, onRatingChange, bottomNavigation }: Props) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [submitted, setSubmitted] = useState<PendingAttempt[]>();
  const [revealed, setRevealed] = useState(false);
  const [submissionError, setSubmissionError] = useState("");
  const submissionLocked = useRef(false);
  const answerBlock = useRef<HTMLElement>(null);
  const checks = useMemo(() => questions.map(question => gradeAnswer(question, answers[question.id] ?? "")), [questions, answers]);
  const incomplete = questions.filter((_, index) => checks[index].status !== "graded");
  const currentSaved = (submitted ?? []).map(item => attempts.find(attempt => attempt.id === item.id && attempt.questionId === item.questionId));
  const savedCount = currentSaved.filter(Boolean).length;
  const fullySaved = !!submitted && savedCount === submitted.length;
  const histories = useMemo(() => Object.fromEntries(questions.map(question => [question.id,
    attempts.filter(item => item.questionId === question.id).sort((a, b) => -compareAttempts(a, b)),
  ])), [questions, attempts]);

  const submit = () => {
    if (submitted || submissionLocked.current || incomplete.length || questions.length < 2) return;
    const occurredAt = new Date().toISOString();
    const items: PendingAttempt[] = [];
    for (const question of questions) {
      const result = gradeAnswer(question, answers[question.id] ?? "");
      if (result.status !== "graded") return;
      items.push({ id: crypto.randomUUID(), questionId: question.id, occurredAt,
        rating: result.rating, selectedAnswer: result.answer, gradingMode: "automatic" });
    }
    submissionLocked.current = true;
    setSubmissionError("");
    try {
      if (!onQueueBatch(items)) { submissionLocked.current = false; return; }
    } catch {
      submissionLocked.current = false;
      setSubmissionError("演習記録を一時保存できませんでした。選択内容を残したまま、もう一度試してください。");
      return;
    }
    setAnswers(Object.fromEntries(items.map(item => [item.questionId, item.selectedAnswer ?? ""])));
    setSubmitted(items);
    setRevealed(true);
  };

  const restart = () => {
    if (!fullySaved) return;
    submissionLocked.current = false;
    setAnswers({}); setSubmitted(undefined); setRevealed(false); setSubmissionError("");
    answerBlock.current?.scrollIntoView({ behavior: "instant", block: "start" });
    answerBlock.current?.focus({ preventScroll: true });
  };

  return <div className="study-layout linked-batch-layout">
    <div className="study-main">
      <section className="content-card linked-problems" aria-label="連問の問題">
        <div className="card-heading"><h2><BookOpen size={19} />問題</h2></div>
        {questions.map(question => <article key={question.id} id={`question-${question.id}`} className="linked-problem" aria-label={`${question.id}の問題`}>
          <div className="linked-item-heading"><div><h3>{question.id}</h3><p>{question.subject}　参照ページ：{question.referencePages.join(" / ")}</p></div>
          </div>
          <QuestionContent question={question} paragraphs={sharedCase.remaining[question.id]} />
        </article>)}
      </section>

      <section className="content-card linked-answer-block" aria-label="連問の解答" ref={answerBlock} tabIndex={-1}>
        <div className="card-heading"><h2>連問の解答</h2><span>{questions.length}問まとめて記録</span></div>
        {questions.map(question => <article className="linked-answer-item" key={question.id} aria-label={`${question.id}の解答`}>
          <h3>{question.id}</h3>
          <AnswerPicker questionId={question.id} input={getQuestionInput(question.questionText)} value={answers[question.id] ?? ""} disabled={!!submitted}
            onChange={value => setAnswers(previous => ({ ...previous, [question.id]: value }))} submitLabel={SUBMIT_LABEL} />
        </article>)}
        <div className="answer-submit-area linked-batch-submit">
          {!submitted ? <>
            <p className="choice-note" aria-live="polite">{incomplete.length ? `未回答・選択数不足：${incomplete.map(question => question.id).join("、")}` : "すべての設問を解答しました。まとめて確認できます。"}</p>
            {submissionError && <p className="answer-count-error" role="alert">{submissionError}</p>}
            <button className="button primary answer-submit-button" onClick={submit} disabled={!!incomplete.length || questions.length < 2}><Check size={18} />{SUBMIT_LABEL}</button>
            <p className="choice-note">全設問の正誤を判定して記録し、解説を表示します。選択だけでは記録されません。</p>
          </> : <div className="linked-batch-status" role="status"><strong>{fullySaved ? `${submitted.length}問の演習記録を保存しました。` : `${savedCount} / ${submitted.length}問 保存確認済み`}</strong>
            {!fullySaved && <p>全設問をまとめて送信しています。通信に失敗した場合も、上の通知から同じ記録を再送できます。</p>}
          </div>}
        </div>
        {submitted && <div className="linked-results" aria-label="連問の判定結果">
          {submitted.map((item, index) => {
            const saved = currentSaved[index];
            const result = checks[index];
            return <section key={item.id} className={`grading-result ${result.status === "graded" && result.correct ? "good" : "wrong"}`} aria-label={`${item.questionId}の判定結果`}>
              <h3>{item.questionId}：{result.status === "graded" && result.correct ? "正解" : "不正解"}</h3>
              <p>あなたの解答：{item.selectedAnswer}　／　正解：{getExpectedAnswer(questions[index])}</p>
              <p>現在の評価：<RatingBadge value={saved?.rating ?? item.rating} /></p>
              {saved ? <>
                <p>自信があれば◎、自信がなければ△に変更できます。</p>
                <RatingEditor attempt={saved} busy={ratingBusy(saved.id)} label={`${item.questionId}の今回の記録`} onChange={onRatingChange} />
                <RatingChangeHistory attempt={saved} />
              </> : <p>クラウドへの保存を確認しています。</p>}
            </section>;
          })}
        </div>}
      </section>

      <section className="content-card linked-explanation-block" aria-label="連問の解説">
        <div className="card-heading"><h2>連問の解説</h2>{revealed && <button className="text-button" onClick={() => setRevealed(false)}>解説を隠す</button>}</div>
        {revealed ? questions.map(question => <article className="linked-explanation-item" key={question.id} aria-label={`${question.id}の解説`}>
          <div className="linked-explanation-heading"><h3>{question.id}</h3><span>正解：<strong>{getExpectedAnswer(question)}</strong></span></div>
          <ExplanationContent questionId={question.id} />
        </article>) : <div className="answer-cover"><BookOpen size={27} /><p>全設問を解き終わったら、まとめて解説を確認しましょう。</p><button className="button primary" onClick={() => setRevealed(true)}>解説だけを見る（記録しない）</button><small>解説を開くだけでは演習記録は増えません。</small></div>}
      </section>

      <section className="content-card recording-card" aria-label="連問の演習記録">
        <div className="card-heading"><h2>今回の演習記録</h2>{fullySaved && <span className="saved-label"><Check size={17} />保存済み</span>}</div>
        <div className="recording-body">
          {submitted ? <><p>{fullySaved ? `${submitted.length}問の解答・評価・日時を保存しました。履歴は問題ごとに残ります。` : "全設問の記録を送信待ちとして保持しています。保存が完了すると、もう一度演習できます。"}</p>
            <div className="recording-actions"><button className="button secondary" disabled={!fullySaved} onClick={restart}><Plus size={17} />連問をもう一度演習する</button></div>
          </> : <p>「{SUBMIT_LABEL}」を押すと、全{questions.length}問をまとめて記録します。</p>}
        </div>
      </section>
      {bottomNavigation}
    </div>
    <aside className="study-aside linked-history" aria-label="連問の演習履歴">
      <section className="content-card"><div className="card-heading"><h2><History size={18} />演習履歴</h2></div>
        {questions.map(question => {
          const history = histories[question.id];
          return <section className="question-history linked-history-item" key={question.id} aria-label={`${question.id}の履歴`}><h3>{question.id}</h3>
            {!loaded ? <p className="muted">履歴を読み込み中です。</p> : history.length ? <>
              <div className="history-summary"><strong>{history.length}<span>回 演習</span></strong><RatingBadge value={history[0].rating} /></div>
              <ol>{history.map((item, index) => <li key={item.id}><div><RatingBadge value={item.rating} /><span>{history.length - index} 回目</span></div><time dateTime={item.occurredAt}>{formatDate(item.occurredAt)}</time>
                {item.selectedAnswer && <p>解答：{item.selectedAnswer}</p>}
                <details className="history-rating-editor"><summary>この回の評価を変更</summary><RatingEditor attempt={item} busy={ratingBusy(item.id)} label={`${question.id}の${history.length - index}回目の記録`} onChange={onRatingChange} /></details>
                <RatingChangeHistory attempt={item} />
              </li>)}</ol>
            </> : <div className="no-history"><RatingBadge /><p>演習記録はまだありません。</p></div>}
          </section>;
        })}
      </section>
      <div className="study-tip"><CloudCheck size={20} /><p>保存した履歴は、同じアカウントで開いた他の端末でも確認できます。</p></div>
    </aside>
  </div>;
}
