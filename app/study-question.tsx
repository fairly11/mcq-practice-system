"use client";

import { useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { BookOpen, History, Check, CloudCheck, Plus } from "lucide-react";
import type { Attempt, Question, Rating } from "../lib/model";
import { compareAttempts } from "../lib/attempt-merge";
import { getQuestionInput, isIncompleteSelection } from "../lib/question-input";
import { gradeAnswer, getExpectedAnswer } from "../lib/grading";
import type { GradeResult } from "../lib/grading";
import AnswerPicker from "./answer-picker";
import QuestionContent from "./question-content";
import ExplanationContent from "./explanation-content";
import { RatingBadge, RatingEditor, RatingChangeHistory, RATINGS, ratingClass, formatDate } from "./practice-rating";

export type PendingAttempt = Omit<Attempt, "savedAt"> & { gradingMode?: "automatic" };

type Props = {
  question: Question;
  paragraphs?: string[];
  linked: boolean;
  bottomNavigation?: ReactNode;
  attempts: Attempt[];
  loaded: boolean;
  onQueueAttempt: (attempt: PendingAttempt) => boolean;
  ratingBusy: (attemptId: string) => boolean;
  onRatingChange: (attempt: Attempt, rating: Rating) => void;
};

/** Each linked question owns its draft and submitted attempt independently. */
export default function StudyQuestion({ question: active, paragraphs, linked, bottomNavigation, attempts, loaded, onQueueAttempt, ratingBusy, onRatingChange }: Props) {
  const [revealed, setRevealed] = useState(false);
  const [selectedRating, setSelectedRating] = useState<Rating>();
  const [selectedAnswer, setSelectedAnswer] = useState("");
  const [currentAttempt, setCurrentAttempt] = useState<string>();
  const [currentResult, setCurrentResult] = useState<Extract<GradeResult, { status: "graded" }>>();
  const submissionLocked = useRef(false);
  const questionRef = useRef<HTMLElement>(null);
  const activeInput = useMemo(() => getQuestionInput(active.questionText), [active]);
  const incompleteAnswer = isIncompleteSelection(selectedAnswer, activeInput);
  const answerCheck = useMemo(() => gradeAnswer(active, selectedAnswer), [active, selectedAnswer]);
  const currentSavedAttempt = attempts.find(item => item.id === currentAttempt);
  // A late response for another question cannot change this question's save state.
  const currentSaveState = !currentAttempt ? "idle" : currentSavedAttempt ? "saved" : "pending";
  const activeHistory = useMemo(() => attempts.filter(item => item.questionId === active.id).sort((a, b) => -compareAttempts(a, b)), [active.id, attempts]);

  const resetAttempt = () => {
    submissionLocked.current = false;
    setRevealed(false); setSelectedRating(undefined); setSelectedAnswer("");
    setCurrentAttempt(undefined); setCurrentResult(undefined);
    questionRef.current?.scrollIntoView({ behavior: "instant", block: "start" });
    questionRef.current?.focus({ preventScroll: true });
  };
  const saveDraft = (automatic = false) => {
    if (currentSaveState !== "idle" || submissionLocked.current) return;
    const result = automatic ? gradeAnswer(active, selectedAnswer) : undefined;
    if (automatic ? result?.status !== "graded" : !selectedRating || incompleteAnswer) return;
    const graded = result?.status === "graded" ? result : undefined;
    const answer = graded ? graded.answer : selectedAnswer.trim();
    const item: PendingAttempt = { id: crypto.randomUUID(), questionId: active.id, rating: graded ? graded.rating : selectedRating!, occurredAt: new Date().toISOString(), ...(answer ? { selectedAnswer: answer } : {}), ...(automatic ? { gradingMode: "automatic" as const } : {}) };
    submissionLocked.current = true;
    if (!onQueueAttempt(item)) { submissionLocked.current = false; return; }
    if (graded) { setCurrentResult(graded); setSelectedAnswer(graded.answer); setSelectedRating(graded.rating); setRevealed(true); }
    setCurrentAttempt(item.id);
  };

  return <article className="study-question" id={`question-${active.id}`} ref={questionRef} tabIndex={-1} aria-label={`${active.id}の演習`}>
    {linked && <header className="study-heading linked-question-heading"><div><div className="study-labels"><span>{active.subject}</span><span>{active.kind}</span></div><h2>{active.id}<small>演習問題</small></h2></div><div className="study-reference"><span>参照ページ</span><strong>{active.referencePages.join(" / ")}</strong></div></header>}
<div className="study-layout"><div className="study-main"><section className="content-card question-card"><div className="card-heading"><h2><BookOpen size={19} />問題</h2></div><QuestionContent question={active} paragraphs={paragraphs} /></section>
              {activeInput && <section className="content-card">
                <AnswerPicker questionId={active.id} input={activeInput} value={selectedAnswer} disabled={currentSaveState !== "idle"} onChange={setSelectedAnswer} />
                <div className="answer-submit-area">
                  {currentResult ? <div className={`grading-result ${currentResult.correct ? "good" : "wrong"}`} role="status">
                    <strong>{currentResult.correct ? "正解" : "不正解"}</strong>
                    <p>あなたの解答：{currentResult.answer}　／　正解：{currentResult.expectedAnswer}</p>
                    <p>{currentSaveState === "saved" ? "判定結果と解答を保存しました。" : "判定結果と解答は送信待ちです。クラウドへの保存を確認しています。"}</p>
                    {currentSavedAttempt && <div className="post-answer-rating">
                      <p>現在の評価：<RatingBadge value={currentSavedAttempt.rating} /></p>
                      <p>自信があれば◎、自信がなければ△に変更できます。</p>
                      <RatingEditor attempt={currentSavedAttempt} busy={ratingBusy(currentSavedAttempt.id)} label="今回の記録" onChange={(attempt, rating) => { onRatingChange(attempt, rating); }} />
                    </div>}
                  </div> : currentSaveState === "idle" && <>
                    {selectedAnswer.trim() && answerCheck?.status === "invalid" && <p className="answer-count-error" role="status">{answerCheck.message}</p>}
                    <button className="button primary answer-submit-button" disabled={answerCheck?.status !== "graded"} onClick={() => { void saveDraft(true); }}><Check size={18} />解答する</button>
                    <p className="choice-note">正誤判定・記録の保存・解説の表示をまとめて行います。</p>
                  </>}
                </div>
              </section>}
              <section className="content-card answer-card"><div className="card-heading"><h2>解答・解説</h2>{revealed && <button className="text-button" onClick={() => setRevealed(false)}>隠す</button>}</div>{revealed ? <div className="explanation-content"><div className="correct-answer"><span>正解</span><strong>{getExpectedAnswer(active)}</strong><small>問題集の記載</small></div><ExplanationContent questionId={active.id} /></div> : <div className="answer-cover"><BookOpen size={27} /><p>解き終わったら、解説を確認しましょう。</p><button className="button primary" onClick={() => setRevealed(true)}>解答・解説を表示</button><small>開くだけでは記録されません。</small></div>}</section>
              <section className="content-card recording-card">
                <div className="card-heading"><h2>今回の演習記録</h2>{currentSaveState === "saved" && <span className="saved-label"><Check size={17} />保存済み</span>}</div>
                <div className="recording-body">
                  <p className="saved-answer-summary">今回の解答：<strong>{selectedAnswer || "未選択"}</strong></p>
                  {currentSaveState !== "idle" ? <>
                    <p className="recorded-rating">現在の評価：<RatingBadge value={currentSavedAttempt?.rating ?? selectedRating} /></p>
                    {currentSavedAttempt && !currentResult && <>
                      <p className="rating-instruction">自信があれば◎、自信がなければ△に変更できます。</p>
                      <RatingEditor attempt={currentSavedAttempt} busy={ratingBusy(currentSavedAttempt.id)} label="今回の記録" onChange={(attempt, rating) => { onRatingChange(attempt, rating); }} />
                      <RatingChangeHistory attempt={currentSavedAttempt} />
                    </>}
                    <div className="recording-actions">{currentSaveState === "saved" ? <>
                      <p>この回の評価と日時を保存しました。</p><button className="button secondary" onClick={() => resetAttempt()}><Plus size={17} />もう一度演習する</button>
                    </> : <>
                      <p>サーバーへの保存を確認しています。通信に失敗した場合は、上の「同じ記録を再送」を使ってください。</p><button className="button primary" disabled>保存を確認中…</button>
                    </>}</div>
                  </> : <>
                    <p className="choice-note">「解答する」を押すと、正解は⚪︎、不正解は×で記録します。解説を開くだけでは記録しません。</p>
                    <details className="manual-recording" key={active.id}>
                      <summary>自己評価で記録する（◎・△など）</summary>
                      <p className="rating-instruction">自分で評価を付けたい場合は、ここから保存できます。</p>
                      {incompleteAnswer && <p className="answer-count-error" role="status">この問題は{activeInput?.selectionCount}つ選ぶ問題です。選択を完了するか、解答をクリアしてください。</p>}
                      <div className="rating-choices" role="group" aria-label="今回の演習評価">{RATINGS.map(rating => <button key={rating} className={`${ratingClass(rating)} ${selectedRating === rating ? "chosen" : ""}`} aria-pressed={selectedRating === rating} aria-label={`今回の演習を${rating}と評価`} onClick={() => setSelectedRating(rating)}>{rating}</button>)}</div>
                      <div className="recording-actions"><p>自動判定を使わず、選んだ評価で記録します。</p><button className="button secondary" onClick={() => { void saveDraft(); }} disabled={!selectedRating || incompleteAnswer}>自己評価を保存</button></div>
                    </details>
                  </>}
                </div>
              </section>

              {bottomNavigation}
            </div><aside className="study-aside"><section className="content-card"><div className="card-heading"><h2><History size={18} />この問題の履歴</h2></div><div className="question-history">{!loaded ? <p className="muted">履歴を読み込み中です。</p> : activeHistory.length ? <><div className="history-summary"><strong>{activeHistory.length}<span>回 演習</span></strong><RatingBadge value={activeHistory[0].rating} /></div><ol>{activeHistory.map((item, index) => <li key={item.id}><div><RatingBadge value={item.rating} /><span>{activeHistory.length - index} 回目</span></div><time dateTime={item.occurredAt}>{formatDate(item.occurredAt)}</time>{item.selectedAnswer && <p>解答：{item.selectedAnswer}</p>}<details className="history-rating-editor"><summary>この回の評価を変更</summary><RatingEditor attempt={item} busy={ratingBusy(item.id)} label={`${activeHistory.length - index}回目の記録`} onChange={(attempt, rating) => { onRatingChange(attempt, rating); }} /></details><RatingChangeHistory attempt={item} /></li>)}</ol></> : <div className="no-history"><span className="rating-badge untouched">未演習</span><p>演習記録はまだありません。</p></div>}</div></section><div className="study-tip"><CloudCheck size={20} /><p>保存した履歴は、同じアカウントで開いた他の端末でも確認できます。</p></div></aside></div>
  </article>;
}
