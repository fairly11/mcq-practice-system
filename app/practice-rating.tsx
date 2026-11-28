import type { Attempt, Rating } from "../lib/model";

export const RATINGS: Rating[] = ["◎", "⚪︎", "△", "×"];
const dateFormatter = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
export const ratingClass = (value?: string) => value === "◎" ? "excellent" : value === "⚪︎" ? "good" : value === "△" ? "uncertain" : value === "×" ? "wrong" : "untouched";
export const formatDate = (value?: string) => value ? dateFormatter.format(new Date(value)) : "未演習";

export function RatingBadge({ value, loading = false }: { value?: Rating; loading?: boolean }) {
  return <span className={`rating-badge ${loading ? "untouched" : ratingClass(value)}`}>{loading ? "読込中" : value ?? "未演習"}</span>;
}

export function RatingEditor({ attempt, busy, onChange, label }: { attempt: Attempt; busy: boolean; onChange: (attempt: Attempt, rating: Rating) => void; label: string }) {
  return <div className="rating-editor">
    <div className="rating-choices" role="group" aria-label={label}>{RATINGS.map(rating => <button key={rating} className={`${ratingClass(rating)} ${attempt.rating === rating ? "chosen" : ""}`} aria-pressed={attempt.rating === rating} aria-label={`${label}を${rating}に変更`} disabled={busy || attempt.rating === rating} onClick={() => onChange(attempt, rating)}>{rating}</button>)}</div>
    <p className="choice-note">{busy ? "評価変更が保存待ちです。上の通知を確認してください。" : "押すと評価だけを変更します。演習回数と日時は変わりません。"}</p>
  </div>;
}

export function RatingChangeHistory({ attempt }: { attempt: Attempt }) {
  if (!attempt.ratingChanges?.length) return null;
  return <details className="rating-change-history"><summary>評価の変更履歴（{attempt.ratingChanges.length}）</summary>
    <p>初回記録：{attempt.originalRating}</p><ul>{attempt.ratingChanges.map(change => <li key={change.id}>{formatDate(change.changedAt)}　{change.rating}</li>)}</ul>
  </details>;
}
