import type { Attempt, Question, Rating, RatingChangeSubmission } from './model.ts';
import { gradeAnswer } from './grading.ts';

export class AttemptError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

type Row = {
  id: string; question_id: string; rating: Rating; occurred_at: string;
  saved_at: string; selected_answer: string | null;
};

type RatingChangeRow = {
  id: string; attempt_id: string; rating: Rating; revision: number; changed_at: string;
};
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function toAttempt(row: Row, changes: RatingChangeRow[] = []): Attempt {
  const latest = changes.at(-1);
  return {
    id: row.id, questionId: row.question_id, rating: latest?.rating ?? row.rating,
    occurredAt: row.occurred_at, savedAt: row.saved_at,
    ...(row.selected_answer === null ? {} : { selectedAnswer: row.selected_answer }),
    ...(latest ? {
      originalRating: row.rating,
      ratingRevision: latest.revision,
      ratingChanges: changes.map(change => ({ id: change.id, rating: change.rating, changedAt: change.changed_at })),
    } : {}),
  };
}

export function validateAttempt(value: unknown, questionIds: Set<string>, now = Date.now()): Attempt {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AttemptError(400, '保存する演習記録の形式を確認してください。');
  }
  const v = value as Record<string, unknown>;
  if (typeof v.id !== 'string' || !UUID_PATTERN.test(v.id)) {
    throw new AttemptError(400, '演習記録の識別番号が不正です。');
  }
  if (typeof v.questionId !== 'string' || !questionIds.has(v.questionId)) {
    throw new AttemptError(400, '問題集に存在しない問題です。');
  }
  if (!['◎', '⚪︎', '△', '×'].includes(v.rating as string)) {
    throw new AttemptError(400, '演習結果を◎・⚪︎・△・×から選んでください。');
  }
  const timestamp = typeof v.occurredAt === 'string' ? Date.parse(v.occurredAt) : NaN;
  if (!Number.isFinite(timestamp) || timestamp < 0 || timestamp > now + 5 * 60_000) {
    throw new AttemptError(400, '演習日時が不正です。端末の日時設定を確認してください。');
  }
  if (v.selectedAnswer !== undefined && (typeof v.selectedAnswer !== 'string' || v.selectedAnswer.length > 200)) {
    throw new AttemptError(400, '解答メモは200文字以内で入力してください。');
  }
  return {
    id: v.id.toLowerCase(), questionId: v.questionId, rating: v.rating as Rating,
    occurredAt: new Date(timestamp).toISOString(),
    ...(v.selectedAnswer === undefined ? {} : { selectedAnswer: v.selectedAnswer as string }),
  };
}

export function validateAttemptSubmission(value: unknown, questions: Map<string, Question>, now = Date.now()): Attempt {
  const questionIds = new Set(questions.keys());
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return validateAttempt(value, questionIds, now);
  }
  const submission = value as Record<string, unknown>;
  // Unmarked submissions may already be waiting in a browser from the original
  // manual-rating UI. Preserve those events exactly instead of regrading them.
  if (submission.gradingMode === undefined) return validateAttempt(value, questionIds, now);
  if (submission.gradingMode !== 'automatic') {
    throw new AttemptError(400, '採点方法を確認してください。');
  }
  const question = typeof submission.questionId === 'string' ? questions.get(submission.questionId) : undefined;
  if (!question) throw new AttemptError(400, '問題集に存在しない問題です。');
  if (typeof submission.selectedAnswer !== 'string' || submission.selectedAnswer.length > 200) {
    throw new AttemptError(400, '解答を200文字以内で入力してください。');
  }
  const graded = gradeAnswer(question, submission.selectedAnswer);
  if (graded.status === 'invalid') throw new AttemptError(400, graded.message);
  // The server derives the result from the supplied answer; a client-provided
  // rating or correctness flag cannot override it.
  return validateAttempt({
    ...submission,
    rating: graded.correct ? '⚪︎' : '×',
    selectedAnswer: graded.answer,
  }, questionIds, now);
}

export async function readAttempts(db: D1Database, userId: string): Promise<Attempt[]> {
  const result = await db.prepare(
    'SELECT id, question_id, rating, occurred_at, saved_at, selected_answer FROM attempts WHERE user_id = ? ORDER BY occurred_at ASC, saved_at ASC, id ASC',
  ).bind(userId).all<Row>();
  const changes = await db.prepare(
    'SELECT id, attempt_id, rating, revision, changed_at FROM attempt_rating_changes WHERE user_id = ? ORDER BY attempt_id ASC, revision ASC',
  ).bind(userId).all<RatingChangeRow>();
  const changesByAttempt = new Map<string, RatingChangeRow[]>();
  for (const change of changes.results) {
    const history = changesByAttempt.get(change.attempt_id) ?? [];
    history.push(change);
    changesByAttempt.set(change.attempt_id, history);
  }
  return result.results.map(row => toAttempt(row, changesByAttempt.get(row.id)));
}

async function readAttemptChanges(db: D1Database, userId: string, attemptId: string): Promise<RatingChangeRow[]> {
  const changes = await db.prepare(
    'SELECT id, attempt_id, rating, revision, changed_at FROM attempt_rating_changes WHERE user_id = ? AND attempt_id = ? ORDER BY revision ASC',
  ).bind(userId, attemptId).all<RatingChangeRow>();
  return changes.results;
}

export async function appendAttempt(db: D1Database, userId: string, attempt: Attempt): Promise<Attempt> {
  // The primary key makes network retries and simultaneous tabs idempotent.
  // It is deliberately not keyed by question/date: every new practice is retained.
  await db.prepare(
    'INSERT INTO attempts (user_id, id, question_id, rating, occurred_at, saved_at, selected_answer) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(user_id, id) DO NOTHING',
  ).bind(userId, attempt.id, attempt.questionId, attempt.rating, attempt.occurredAt,
    new Date().toISOString(), attempt.selectedAnswer ?? null).run();
  const row = await db.prepare(
    'SELECT id, question_id, rating, occurred_at, saved_at, selected_answer FROM attempts WHERE user_id = ? AND id = ?',
  ).bind(userId, attempt.id).first<Row>();
  if (!row) throw new AttemptError(503, '保存結果を確認できませんでした。同じ記録を再送してください。');
  // Compare a delayed initial POST with the immutable original, not a later
  // self-rating. The response still includes the newest rating correction.
  const saved = toAttempt(row);
  if (saved.questionId !== attempt.questionId || saved.rating !== attempt.rating ||
      saved.occurredAt !== attempt.occurredAt || saved.selectedAnswer !== attempt.selectedAnswer) {
    throw new AttemptError(409, '同じ識別番号で異なる記録が保存されています。未送信の記録を書き出して保管してください。');
  }
  return toAttempt(row, await readAttemptChanges(db, userId, attempt.id));
}

export function validateRatingChange(value: unknown): RatingChangeSubmission {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AttemptError(400, '変更する演習評価の形式を確認してください。');
  }
  const change = value as Record<string, unknown>;
  if (typeof change.id !== 'string' || !UUID_PATTERN.test(change.id) ||
      typeof change.attemptId !== 'string' || !UUID_PATTERN.test(change.attemptId)) {
    throw new AttemptError(400, '演習評価の識別番号が不正です。');
  }
  if (!['◎', '⚪︎', '△', '×'].includes(change.rating as string)) {
    throw new AttemptError(400, '演習結果を◎・⚪︎・△・×から選んでください。');
  }
  if (typeof change.expectedRevision !== 'number' || !Number.isSafeInteger(change.expectedRevision) ||
      change.expectedRevision < 0 || change.expectedRevision >= Number.MAX_SAFE_INTEGER) {
    throw new AttemptError(400, '演習評価の更新状態が不正です。履歴を再読み込みしてください。');
  }
  return {
    id: change.id.toLowerCase(), attemptId: change.attemptId.toLowerCase(),
    rating: change.rating as Rating, expectedRevision: change.expectedRevision,
  };
}

export async function appendRatingChange(db: D1Database, userId: string, change: RatingChangeSubmission): Promise<Attempt> {
  // Checking the expected revision and inserting are one atomic SQL statement.
  // The unique revision key also prevents concurrent changes from both winning.
  await db.prepare(
    `INSERT INTO attempt_rating_changes (user_id, id, attempt_id, rating, revision, changed_at)
     SELECT ?, ?, ?, ?, ?, ?
     WHERE EXISTS (SELECT 1 FROM attempts WHERE user_id = ? AND id = ?)
       AND COALESCE((SELECT MAX(revision) FROM attempt_rating_changes WHERE user_id = ? AND attempt_id = ?), 0) = ?
     ON CONFLICT DO NOTHING`,
  ).bind(userId, change.id, change.attemptId, change.rating, change.expectedRevision + 1,
    new Date().toISOString(), userId, change.attemptId, userId, change.attemptId, change.expectedRevision).run();
  const stored = await db.prepare(
    'SELECT id, attempt_id, rating, revision, changed_at FROM attempt_rating_changes WHERE user_id = ? AND id = ?',
  ).bind(userId, change.id).first<RatingChangeRow>();
  if (stored && (stored.attempt_id !== change.attemptId || stored.rating !== change.rating ||
      stored.revision !== change.expectedRevision + 1)) {
    throw new AttemptError(409, '同じ識別番号で異なる評価変更が保存されています。履歴を再読み込みしてください。');
  }
  const row = await db.prepare(
    'SELECT id, question_id, rating, occurred_at, saved_at, selected_answer FROM attempts WHERE user_id = ? AND id = ?',
  ).bind(userId, change.attemptId).first<Row>();
  if (!row) throw new AttemptError(404, '変更する演習記録が見つかりません。履歴を再読み込みしてください。');
  if (!stored) throw new AttemptError(409, 'この演習の評価は別の画面で変更されています。履歴を再読み込みして、最新の評価を確認してください。');
  // An old retry is acknowledged, but returns the latest state rather than
  // reapplying its rating over a newer change from another device.
  return toAttempt(row, await readAttemptChanges(db, userId, change.attemptId));
}
