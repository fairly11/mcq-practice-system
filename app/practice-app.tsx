"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BookOpen, LibraryBig, ListChecks, History, Search, SlidersHorizontal, Download, RefreshCw, Check, CloudCheck, CloudOff, LockKeyhole, X } from "lucide-react";
import type { Question, Attempt } from "../lib/model";
import StudyQuestion from "./study-question";
import LinkedStudy from "./linked-study";
import { useAttemptBatches } from "./use-attempt-batches";
import type { PendingAttempt } from "./study-question";
import { getLinkedQuestions, getSharedCase, getStudyPageNavigation } from "../lib/linked-questions";
import { RatingBadge, RatingChangeHistory, RATINGS, formatDate, ratingClass } from "./practice-rating";
import "./linked-study.css";
import AppNavigation from "./app-navigation";
import { useRatingUpdates } from "./use-rating-updates";
import { compareAttempts, mergeAttempts } from "../lib/attempt-merge";
import { ATTEMPT_USER_HEADER } from "../lib/attempt-user-header";

type View = "questions" | "mapping" | "history" | "study";
type SortKey = "number" | "reference" | "last" | "rating";
const collator = new Intl.Collator("ja", { numeric: true, sensitivity: "base" });
export default function PracticeApp({ questions, userId }: { questions: Question[]; userId: string }) {
  const [view, setView] = useState<View>("questions");
  const [search, setSearch] = useState("");
  const [section, setSection] = useState("all");
  const [statusFilter, setStatusFilter] = useState("all");
  const [sortKey, setSortKey] = useState<SortKey>("number");
  const [descending, setDescending] = useState(false);
  const [attempts, setAttempts] = useState<Attempt[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [syncError, setSyncError] = useState("");
  const [lastSynced, setLastSynced] = useState<string>();
  const [pending, setPending] = useState<PendingAttempt[]>([]);
  const [pendingError, setPendingError] = useState("");
  const [sending, setSending] = useState(false);
  const [activeId, setActiveId] = useState<string>();
  const [studyIds, setStudyIds] = useState<string[]>([]);
  const [studySession, setStudySession] = useState(0);
  const [notice, setNotice] = useState("");
  const sendingIds = useRef(new Set<string>());
  const refreshInFlight = useRef(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const queuePrefix = `mcq-practice:pending:${userId}:`;

  const readQueue = useCallback(() => {
    const records: PendingAttempt[] = [];
    try {
      for (let index = 0; index < localStorage.length; index += 1) {
        const key = localStorage.key(index);
        if (!key?.startsWith(queuePrefix)) continue;
        const value = JSON.parse(localStorage.getItem(key) || "null") as PendingAttempt | null;
        if (!value || !value.id || !value.questionId || !RATINGS.includes(value.rating) || !value.occurredAt) {
          throw new Error("保存待ちの記録を読み込めませんでした。ブラウザのデータを削除せず、この表示をお知らせください。");
        }
        records.push(value);
      }
      setPending(records.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt)));
      return records;
    } catch (error) {
      setPendingError(error instanceof Error ? error.message : "このブラウザの保存待ち記録を読み込めませんでした。");
      return records;
    }
  }, [queuePrefix]);

  const refresh = useCallback(async () => {
    if (refreshInFlight.current) return;
    refreshInFlight.current = true;
    setRefreshing(true);
    try {
      const response = await fetch("/api/attempts", { headers: { [ATTEMPT_USER_HEADER]: userId }, cache: "no-store", signal: AbortSignal.timeout(20_000) });
      if (!response.ok) throw new Error(response.status === 401 ? "ログイン状態を確認できません。ページを再読み込みしてください。" : response.status === 409 ? "ログイン中のアカウントが切り替わった可能性があります。画面を再読み込みしてください。" : "演習履歴を取得できませんでした。通信状態を確認して再試行してください。");
      const result = await response.json() as { attempts: Attempt[] };
      if (!Array.isArray(result.attempts)) throw new Error("演習履歴の読み込みに失敗しました。");
      setAttempts(previous => mergeAttempts(previous, result.attempts));
      setLoaded(true);
      setSyncError("");
      setLastSynced(new Date().toISOString());
    } catch (error) {
      setSyncError(error instanceof Error ? error.message : "履歴の同期に失敗しました。");
    } finally {
      refreshInFlight.current = false;
      setRefreshing(false);
    }
  }, [userId]);

  const onRatingSaved = useCallback((attempt: Attempt) => {
    setAttempts(previous => mergeAttempts(previous, [attempt]));
    setLastSynced(new Date().toISOString());
    setNotice(`${attempt.questionId} の評価を${attempt.rating}に変更しました。`);
  }, []);
  const ratingUpdates = useRatingUpdates(userId, onRatingSaved, refresh);
  const ratingBusy = (id: string) => ratingUpdates.pending.some(item => item.attemptId === id);
  const onBatchSaved = useCallback((records: Attempt[]) => {
    setAttempts(previous => mergeAttempts(previous, records));
    setLastSynced(new Date().toISOString());
    setNotice(`連問${records.length}問の演習記録を保存しました。`);
  }, []);
  const batchUpdates = useAttemptBatches(userId, onBatchSaved);

  const sendAttempt = useCallback(async (item: PendingAttempt) => {
    if (sendingIds.current.has(item.id)) return;
    sendingIds.current.add(item.id);
    setSending(true);
    try {
      const response = await fetch("/api/attempts", { method: "POST", headers: { "Content-Type": "application/json", [ATTEMPT_USER_HEADER]: userId }, body: JSON.stringify(item), signal: AbortSignal.timeout(20_000) });
      const result = await response.json() as { attempt?: Attempt; error?: string };
      if (!response.ok || result.attempt?.id !== item.id) throw new Error(result.error || "サーバーへの保存を確認できませんでした。同じ記録を再送できます。");
      setAttempts(previous => mergeAttempts(previous, [result.attempt!]));
      try { localStorage.removeItem(queuePrefix + item.id); } catch { /* The server receipt is authoritative; retry remains idempotent. */ }
      setLastSynced(new Date().toISOString());
      setPendingError("");
      setNotice(`${item.questionId} の演習記録を保存しました。`);
      return true;
    } catch (error) {
      setPendingError(error instanceof Error ? error.message : "保存できませんでした。記録はこのブラウザで送信待ちになっています。");
      return false;
    } finally {
      sendingIds.current.delete(item.id);
      setSending(sendingIds.current.size > 0);
      readQueue();
    }
  }, [queuePrefix, readQueue, userId]);

  const retryPending = useCallback(async () => {
    const records = readQueue();
    for (const item of records) await sendAttempt(item);
    await refresh();
  }, [readQueue, sendAttempt, refresh]);

  useEffect(() => {
    readQueue();
    void refresh();
    void retryPending();
    const onFocus = () => { readQueue(); void refresh(); };
    const onStorage = (event: StorageEvent) => { if (event.key?.startsWith(queuePrefix)) { readQueue(); void refresh(); } };
    const onOnline = () => { void retryPending(); };
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, 30_000);
    window.addEventListener("focus", onFocus);
    window.addEventListener("storage", onStorage);
    window.addEventListener("online", onOnline);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", onFocus); window.removeEventListener("storage", onStorage); window.removeEventListener("online", onOnline); };
  }, [readQueue, refresh, retryPending, queuePrefix]);

  const latest = useMemo(() => {
    const result = new Map<string, Attempt>();
    for (const attempt of attempts) {
      const previous = result.get(attempt.questionId);
      if (!previous || compareAttempts(previous, attempt) < 0) result.set(attempt.questionId, attempt);
    }
    return result;
  }, [attempts]);
  const questionById = useMemo(() => new Map(questions.map(question => [question.id, question])), [questions]);
  const counts = useMemo(() => {
    const result = { practiced: 0, "◎": 0, "⚪︎": 0, "△": 0, "×": 0 };
    for (const question of questions) { const item = latest.get(question.id); if (item) { result.practiced += 1; result[item.rating] += 1; } }
    return result;
  }, [questions, latest]);
  const sections = useMemo(() => [...new Set(questions.map(question => question.section))], [questions]);
  const matchesSearch = useCallback((question: Question) => {
    const term = search.trim().normalize("NFKC").toLocaleLowerCase();
    return !term || [question.id, question.subject, question.section, ...question.referencePages].join(" ").normalize("NFKC").toLocaleLowerCase().includes(term);
  }, [search]);
  const filtered = useMemo(() => {
    const result = questions.filter(question => {
      const last = latest.get(question.id);
      return matchesSearch(question) && (section === "all" || question.section === section) && (statusFilter === "all" || (loaded && (statusFilter === "unseen" ? !last : statusFilter === "review" ? last?.rating === "△" || last?.rating === "×" : last?.rating === statusFilter)));
    });
    const rank = (question: Question) => { const rating = latest.get(question.id)?.rating; return rating ? RATINGS.indexOf(rating) : 4; };
    return result.sort((a, b) => {
      let compare = 0;
      if (sortKey === "number") compare = a.order - b.order;
      if (sortKey === "reference") compare = collator.compare(a.referencePages[0] || "", b.referencePages[0] || "");
      if (sortKey === "last") compare = (latest.get(a.id)?.occurredAt || "").localeCompare(latest.get(b.id)?.occurredAt || "");
      if (sortKey === "rating") compare = rank(a) - rank(b);
      return (descending ? -compare : compare) || a.order - b.order;
    });
  }, [questions, latest, matchesSearch, section, statusFilter, loaded, sortKey, descending]);
  const history = useMemo(() => [...attempts].filter(item => {
    const question = questionById.get(item.questionId);
    return question && matchesSearch(question) && (section === "all" || question.section === section) && (statusFilter === "all" || statusFilter === item.rating || (statusFilter === "review" && (item.rating === "△" || item.rating === "×")));
  }).sort((a, b) => -compareAttempts(a, b)), [attempts, questionById, matchesSearch, section, statusFilter]);
  const active = activeId ? questionById.get(activeId) : undefined;
  const pageQuestions = useMemo(() => active ? getLinkedQuestions(active.id, questions) : [], [active, questions]);
  const linked = pageQuestions.length > 1;
  const sharedCase = useMemo(() => linked ? getSharedCase(pageQuestions) : { paragraphs: [], remaining: {} as Record<string, string[]> }, [linked, pageQuestions]);
  const pageNavigation = useMemo(() => active ? getStudyPageNavigation(active.id, studyIds) : {}, [active, studyIds]);
  const studyPages = useMemo(() => [...new Set(studyIds.map(id => getLinkedQuestions(id, questions)[0]?.id ?? id))], [studyIds, questions]);
  const activePageIndex = studyPages.indexOf(pageQuestions[0]?.id ?? "");
  const beginQuestion = (id: string, ids = studyIds) => {
    setActiveId(id); setStudyIds(ids); setView("study"); setStudySession(session => session + 1); setNotice("");
    window.scrollTo({ top: 0, behavior: "instant" });
    window.setTimeout(() => headingRef.current?.focus(), 0);
  };
  const openQuestion = (id: string) => beginQuestion(id, filtered.some(question => question.id === id) ? filtered.map(question => question.id) : [id]);
  const changeView = (next: View) => { setView(next); if (next === "history" && statusFilter === "unseen") setStatusFilter("all"); setNotice(""); window.scrollTo({ top: 0, behavior: "instant" }); };
  const queueAttempt = useCallback((item: PendingAttempt): boolean => {
    try { localStorage.setItem(queuePrefix + item.id, JSON.stringify(item)); }
    catch { setPendingError("このブラウザに記録を一時保存できないため、送信を始めていません。ブラウザの空き容量や保存設定を確認してください。"); return false; }
    readQueue();
    void sendAttempt(item);
    return true;
  }, [queuePrefix, readQueue, sendAttempt]);
  const exportHistory = () => {
    const data = { format: "mcq-practice-history-v1", exportedAt: new Date().toISOString(), timeZone: "Asia/Tokyo", attempts, pending: readQueue(), pendingBatches: batchUpdates.readQueue(), pendingRatingChanges: ratingUpdates.readQueue() };
    const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
    const link = document.createElement("a"); link.href = url; link.download = `mcq-practice-history_${new Date().toISOString().slice(0, 10)}.json`; link.click(); URL.revokeObjectURL(url);
  };
  const resetFilters = () => { setSearch(""); setSection("all"); setStatusFilter("all"); };
  const pageTitle = view === "history" ? "すべての演習履歴" : view === "mapping" ? "参照ページ一覧" : "問題一覧";

  const bottomNavigation = (<nav className="study-bottom-navigation" aria-label="問題下部の移動">
            <button className="button secondary" disabled={!pageNavigation.previousId} onClick={() => pageNavigation.previousId && beginQuestion(pageNavigation.previousId)}>前の問題</button>
            <span>{!pageNavigation.nextId ? "最後の問題です" : `${activePageIndex + 1} / ${studyPages.length} ページ`}</span>
            <button className="button primary" disabled={!pageNavigation.nextId} onClick={() => pageNavigation.nextId && beginQuestion(pageNavigation.nextId)}>次の問題</button>
          </nav>);

  return (
    <div className="app-shell">
      <AppNavigation><aside className="sidebar">
        <a className="brand" href="/" aria-label="MCQ Practiceの問題一覧"><span className="brand-icon"><BookOpen size={23} /></span><span>MCQ Practice<small>演習と記録</small></span></a>
        <div className="sidebar-caption">選択式問題の学習</div>
        <nav aria-label="メインメニュー" className="main-nav">
          <button className={view === "questions" || view === "study" ? "nav-item active" : "nav-item"} onClick={() => changeView("questions")}><ListChecks size={20} /><span>問題一覧</span><span className="nav-count">{questions.length}</span></button>
          <button className={view === "mapping" ? "nav-item active" : "nav-item"} onClick={() => changeView("mapping")}><LibraryBig size={20} /><span>参照ページ一覧</span></button>
          <button className={view === "history" ? "nav-item active" : "nav-item"} onClick={() => changeView("history")}><History size={20} /><span>すべての履歴</span></button>
        </nav>
        <div className="sidebar-progress"><div><span>演習した問題</span><strong>{loaded ? counts.practiced : "…"}<small> / {questions.length}</small></strong></div><progress aria-label="演習済みの割合" value={loaded ? counts.practiced : 0} max={questions.length} /><p>何度解いても、毎回の記録を残します。</p></div>
        <div className="sidebar-bottom"><LockKeyhole size={17} /><span>履歴は自分専用<br /><small>複数の端末で履歴を共有</small></span></div>
      </aside></AppNavigation>
      <main className="main-content">
        <div className="topbar"><span className="eyebrow">MCQ Practice <span>演習ノート</span></span><div className={`sync-state ${syncError ? "sync-warning" : ""}`} title={lastSynced ? `最終同期 ${formatDate(lastSynced)}` : undefined}>{syncError ? <CloudOff size={17} /> : <CloudCheck size={17} />}<span>{syncError ? "同期を確認してください" : loaded ? "クラウドに保存" : "履歴を読み込み中"}</span><button className="icon-button" aria-label="演習履歴を再読み込み" title="演習履歴を再読み込み" disabled={refreshing} onClick={() => { void refresh(); }}><RefreshCw size={16} className={refreshing ? "spinning" : ""} /></button></div></div>
        {syncError && <div className="alert alert-error" role="alert"><span>{syncError}{loaded ? " 前回取得した履歴を表示しています。" : " 履歴の取得前は未演習かどうかを判定しません。"}</span><button onClick={() => { void refresh(); }}>再読み込み</button></div>}
        {(pending.length > 0 || pendingError) && <div className="alert alert-pending" role="status"><div><strong>{pending.length > 0 ? `${pending.length}件の演習記録が送信待ちです` : "演習記録の保存を確認してください"}</strong><p>{pendingError || "このブラウザに一時保存しています。サーバーで保存が確認できるまで、履歴には加えません。"}</p></div><button disabled={sending || !pending.length} onClick={() => { void retryPending(); }}>{sending ? "送信中…" : "同じ記録を再送"}</button></div>}
        {(batchUpdates.pending.length > 0 || batchUpdates.error) && <div className="alert alert-pending" role="status">
          <div><strong>{batchUpdates.pending.length ? `${batchUpdates.pending.length}組の連問が保存待ちです` : "連問の保存を確認してください"}</strong><p>{batchUpdates.error || "このブラウザに解答を保持しています。全設問の保存を確認してから履歴に反映します。"}</p></div>
          <button disabled={batchUpdates.sending || !batchUpdates.pending.length} onClick={() => { void batchUpdates.retry(); }}>{batchUpdates.sending ? "送信中…" : "連問の記録を再送"}</button>
        </div>}
        {(ratingUpdates.pending.length > 0 || ratingUpdates.error) && <div className="alert alert-pending rating-update-alert" role="status">
          <div><strong>{ratingUpdates.pending.length ? `${ratingUpdates.pending.length}件の評価変更が保存待ちです` : "評価変更の保存を確認してください"}</strong><p>{ratingUpdates.error || "元の演習記録は保存済みです。評価の変更を送信しています。"}</p>
            {ratingUpdates.pending.filter(item => item.conflict).map(item => <div key={item.id} className="rating-conflict"><span>{item.questionId}：{item.rating}への変更は反映していません。</span><button onClick={() => { void ratingUpdates.useLatest(item.id); }}>保存済みの最新評価を使う</button></div>)}
          </div>
          <button disabled={ratingUpdates.sending || !ratingUpdates.pending.some(item => !item.conflict)} onClick={() => { void ratingUpdates.retry(); }}>{ratingUpdates.sending ? "送信中…" : "評価変更を再送"}</button>
        </div>}
        {view !== "study" && <>
          <header className="page-heading"><div><p className="overline">MY STUDY NOTE</p><h1>{pageTitle}</h1><p>{view === "history" ? "各回の評価と日時を、すべて記録しています。日時は日本時間です。" : view === "mapping" ? "問題に登録された参照ページを一覧で確認できます。" : "問題を選んで、今日の演習を始めましょう。"}</p></div>{view === "questions" ? <button className="button primary start-button" disabled={!filtered.length} onClick={() => openQuestion(filtered[0].id)}><BookOpen size={18} />表示中の問題を演習</button> : view === "history" ? <button className="button secondary" disabled={!loaded} onClick={exportHistory}><Download size={17} />全履歴を保存</button> : null}</header>
          {view === "questions" && <section className="stats-grid" aria-label="演習の進み具合"><div className="stat-card"><span>収録問題</span><div><strong>{questions.length}</strong><small>問</small></div><p>登録されている問題</p></div><button className={`stat-card ${statusFilter === "unseen" ? "selected" : ""}`} onClick={() => setStatusFilter(statusFilter === "unseen" ? "all" : "unseen")}><span>未演習</span><div><strong>{loaded ? questions.length - counts.practiced : "—"}</strong><small>問</small></div><p>まだ記録のない問題</p></button><button className={`stat-card ${statusFilter === "review" ? "selected" : ""}`} onClick={() => setStatusFilter(statusFilter === "review" ? "all" : "review")}><span>最新の記録が △・×</span><div><strong>{loaded ? counts["△"] + counts["×"] : "—"}</strong><small>問</small></div><p>復習する問題を探す</p></button><div className="stat-card"><span>総演習回数</span><div><strong>{loaded ? attempts.length : "—"}</strong><small>回</small></div><p>これまでの記録すべて</p></div></section>}
          <section className="list-panel">
            <div className="filters"><label className="search-box"><Search size={19} /><input value={search} onChange={event => setSearch(event.target.value)} placeholder="問題番号・参照ページ・分類で検索" aria-label="問題番号・参照ページ・分類で検索" />{search && <button aria-label="検索を消去" onClick={() => setSearch("")}><X size={16} /></button>}</label><label className="select-label"><span>分類</span><select value={section} onChange={event => setSection(event.target.value)}><option value="all">すべて</option>{sections.map(value => <option key={value} value={value}>{value}</option>)}</select></label></div>
            <div className="filter-bottom"><div className="rating-filters" role="group" aria-label={view === "history" ? "演習記録で絞り込み" : "最新の演習記録で絞り込み"}><button className={statusFilter === "all" ? "chosen" : ""} onClick={() => setStatusFilter("all")}>すべて</button>{RATINGS.map(rating => <button key={rating} className={statusFilter === rating ? `chosen ${ratingClass(rating)}` : ratingClass(rating)} onClick={() => setStatusFilter(rating)} aria-label={`${rating}の記録で絞り込み`}>{rating}</button>)}{view !== "history" && <button className={statusFilter === "unseen" ? "chosen" : ""} onClick={() => setStatusFilter("unseen")}>未演習</button>}</div>{view !== "history" && <div className="sort-controls"><SlidersHorizontal size={16} /><label className="sr-only" htmlFor="sort-key">並び替え</label><select id="sort-key" value={sortKey} onChange={event => setSortKey(event.target.value as SortKey)}><option value="number">問題番号</option><option value="reference">参照ページ</option><option value="last">最終演習日</option><option value="rating">演習記録</option></select><button onClick={() => setDescending(value => !value)} aria-label={descending ? "昇順に変更" : "降順に変更"}>{descending ? "降順" : "昇順"}</button></div>}</div>
            <div className="list-caption"><span>{view === "history" ? `${history.length} 件の記録` : `${filtered.length} / ${questions.length} 問`}</span><span>{view === "history" ? "新しい演習から表示" : "演習記録は最新の評価を表示"}</span></div>
            {view === "history" ? <>
              {!loaded ? <div className="empty-state">演習履歴を読み込んでいます。</div> : history.length ? <div className="table-scroll"><table className="question-table history-table"><thead><tr><th>演習日時</th><th>問題番号</th><th>演習記録</th><th>解答</th></tr></thead><tbody>{history.map(item => <tr key={item.id}><td data-label="演習日時">{formatDate(item.occurredAt)}</td><td data-label="問題番号"><button className="question-link" onClick={() => openQuestion(item.questionId)}>{item.questionId}</button></td><td data-label="演習記録"><RatingBadge value={item.rating} /><RatingChangeHistory attempt={item} /></td><td data-label="解答" className="answer-note">{item.selectedAnswer || "—"}</td></tr>)}</tbody></table></div> : <div className="empty-state"><History size={30} /><h2>表示できる演習記録はありません</h2><p>{attempts.length ? "検索や絞り込みの条件を変えてください。" : "演習画面で「解答する」を押すと、判定結果と解答がここに残ります。"}</p>{attempts.length > 0 && <button className="button secondary" onClick={resetFilters}>絞り込みを解除</button>}</div>}
            </> : filtered.length ? <div className="table-scroll"><table className={`question-table ${view === "mapping" ? "mapping-table" : ""}`}><thead><tr><th><button onClick={() => { setSortKey("number"); setDescending(sortKey === "number" ? !descending : false); }}>問題番号</button></th><th><button onClick={() => { setSortKey("reference"); setDescending(sortKey === "reference" ? !descending : false); }}>参照ページ</button></th>{view === "mapping" ? <th>分類</th> : <><th><button onClick={() => { setSortKey("last"); setDescending(sortKey === "last" ? !descending : true); }}>最終演習日</button></th><th><button onClick={() => { setSortKey("rating"); setDescending(sortKey === "rating" ? !descending : false); }}>演習記録</button></th></>}</tr></thead><tbody>{filtered.map(question => { const last = latest.get(question.id); return <tr key={question.id}><td data-label="問題番号"><button className="question-link" onClick={() => openQuestion(question.id)}>{question.id}<span>{question.subject}</span></button></td><td data-label="参照ページ"><div className="reference-pages">{question.referencePages.map(page => <span key={page}>{page}</span>)}</div></td>{view === "mapping" ? <td data-label="分類">{question.subject}</td> : <><td data-label="最終演習日" className={!last ? "muted" : ""}>{loaded ? formatDate(last?.occurredAt) : "読み込み中"}</td><td data-label="演習記録"><RatingBadge value={last?.rating} loading={!loaded} /></td></>}</tr>; })}</tbody></table></div> : <div className="empty-state"><Search size={30} /><h2>条件に合う問題がありません</h2><p>問題番号や絞り込みを変更してください。</p><button className="button secondary" onClick={resetFilters}>絞り込みを解除</button></div>}
          </section>
          <p className="page-footnote">解説の閲覧だけでは演習記録はつきません。<span>日時：日本時間</span></p>
        </>}
        {view === "study" && active && <>
          <div className="study-navigation"><button className="text-button" onClick={() => changeView("questions")}>問題一覧に戻る</button><span>表示中の {activePageIndex + 1} / {studyPages.length} ページ</span><div><button className="button small secondary" disabled={!pageNavigation.previousId} onClick={() => pageNavigation.previousId && beginQuestion(pageNavigation.previousId)}>前の問題</button><button className="button small secondary" disabled={!pageNavigation.nextId} onClick={() => pageNavigation.nextId && beginQuestion(pageNavigation.nextId)}>次の問題</button></div></div>
          <header className="study-heading"><div><div className="study-labels"><span>分類：{active.section}</span><span>{linked ? `${pageQuestions.length}問の連問` : active.subject}</span>{!linked && <span>{active.kind}</span>}</div><h1 ref={headingRef} tabIndex={-1}>{linked ? "連問演習" : active.id}<small>{linked ? pageQuestions.map(question => question.id).join(" / ") : "演習問題"}</small></h1></div>{!linked && <div className="study-reference"><span>参照ページ</span><strong>{active.referencePages.join(" / ")}</strong></div>}</header>
          {linked && <div className="linked-study-intro"><p>全{pageQuestions.length}問を選択して「解答を確認して記録」を押すと、一度に採点・保存できます。</p>{pageQuestions.some(question => !studyIds.includes(question.id)) && <p>連問のため、一覧の表示条件に含まれない設問も表示しています。</p>}<nav className="linked-question-links" aria-label="この連問の設問">{pageQuestions.map(question => <a href={`#question-${question.id}`} key={question.id}>{question.id}</a>)}</nav></div>}
          {linked && sharedCase.paragraphs.length > 0 && <section className="content-card shared-case" aria-label="連問の共通の問題文"><div className="card-heading"><h2><BookOpen size={19} />共通の問題文</h2></div><div className="question-content"><div className="question-text">{sharedCase.paragraphs.map((paragraph, index) => <p key={index}>{paragraph}</p>)}</div></div></section>}
          {linked && sharedCase.paragraphs.length === 0 && <p className="linked-case-note">問題文に設問ごとの差があるため、各設問に本文を表示しています。</p>}
          {linked ? <LinkedStudy key={`${studySession}-${pageQuestions[0].id}`} questions={pageQuestions} sharedCase={sharedCase} attempts={attempts} loaded={loaded} onQueueBatch={batchUpdates.queue} ratingBusy={ratingBusy} onRatingChange={(attempt, rating) => { void ratingUpdates.changeRating(attempt, rating); }} bottomNavigation={bottomNavigation} /> : <div className="single-study-question">
            <StudyQuestion key={`${studySession}-${active.id}`} question={active} linked={false} attempts={attempts} loaded={loaded} onQueueAttempt={queueAttempt} ratingBusy={ratingBusy} onRatingChange={(attempt, rating) => { void ratingUpdates.changeRating(attempt, rating); }} bottomNavigation={bottomNavigation} />
          </div>}


        </>}
        {notice && <div className="toast" role="status"><Check size={18} /><span>{notice}</span><button onClick={() => setNotice("")} aria-label="通知を閉じる"><X size={16} /></button></div>}
      </main>
    </div>
  );
}
