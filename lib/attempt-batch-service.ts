import linkedGroups from '../data/linked-question-groups.json' with { type: 'json' };
import type { Attempt, Question, Rating } from './model.ts';
import { AttemptError, validateAttemptSubmission } from './attempt-service.ts';

/** A batch is one complete reviewed linked case, graded before any write. */
export function validateAttemptBatchSubmission(value: unknown, questions: Map<string, Question>, now = Date.now()): Attempt[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AttemptError(400, '連問の解答をまとめて送信してください。');
  }
  const submissions = (value as Record<string, unknown>).attempts;
  if (!Array.isArray(submissions) || submissions.length < 2 || submissions.length > 3) {
    throw new AttemptError(400, '連問の全設問に解答してください。');
  }
  const attempts = submissions.map(submission => {
    if (!submission || typeof submission !== 'object' || Array.isArray(submission) || submission.gradingMode !== 'automatic') {
      throw new AttemptError(400, '連問の一括記録では解答を自動判定します。');
    }
    return validateAttemptSubmission(submission, questions, now);
  });
  return validateBatchShape(attempts);
}

function validateBatchShape(attempts: Attempt[]): Attempt[] {
  if (attempts.length < 2 || attempts.length > 3 || new Set(attempts.map(attempt => attempt.id)).size !== attempts.length ||
      new Set(attempts.map(attempt => attempt.questionId)).size !== attempts.length) {
    throw new AttemptError(400, '連問の記録に不足または重複があります。');
  }
  const group = linkedGroups.find(group => group.questionIds.includes(attempts[0].questionId));
  if (!group || group.questionIds.length !== attempts.length || attempts.some(attempt => !group.questionIds.includes(attempt.questionId))) {
    throw new AttemptError(400, '同じ連問の全設問をまとめて記録してください。');
  }
  if (attempts.some(attempt => attempt.occurredAt !== attempts[0].occurredAt)) {
    throw new AttemptError(400, '連問の演習日時が一致していません。同じ記録を確認してください。');
  }
  const byQuestion = new Map(attempts.map(attempt => [attempt.questionId, attempt]));
  return group.questionIds.map(id => byQuestion.get(id)!);
}

type Row = {
  id: string; question_id: string; rating: Rating; occurred_at: string;
  saved_at: string; selected_answer: string | null;
};
type ChangeRow = {
  id: string; attempt_id: string; rating: Rating; revision: number; changed_at: string;
};

function immutableMatches(row: Row, attempt: Attempt): boolean {
  return row.question_id === attempt.questionId && row.rating === attempt.rating &&
    row.occurred_at === attempt.occurredAt && row.selected_answer === (attempt.selectedAnswer ?? null);
}

/** One SQL statement keeps all records together, including conflict handling. */
export async function appendAttemptBatch(db: D1Database, userId: string, submitted: Attempt[]): Promise<Attempt[]> {
  const attempts = validateBatchShape(submitted);
  const savedAt = new Date().toISOString();
  const values = attempts.flatMap(attempt => [userId, attempt.id, attempt.questionId, attempt.rating,
    attempt.occurredAt, savedAt, attempt.selectedAnswer ?? null]);
  try {
    await db.prepare(
      `INSERT INTO attempts (user_id, id, question_id, rating, occurred_at, saved_at, selected_answer)
       VALUES ${attempts.map(() => '(?, ?, ?, ?, ?, ?, ?)').join(', ')}
       ON CONFLICT(user_id, id) DO UPDATE SET id = CASE
         WHEN attempts.question_id = excluded.question_id AND attempts.rating = excluded.rating
          AND attempts.occurred_at = excluded.occurred_at AND attempts.selected_answer IS excluded.selected_answer
         THEN attempts.id ELSE NULL END`,
    ).bind(...values).run();
  } catch (error) {
    // A mismatched UUID must abort the entire INSERT. The deliberate NOT NULL
    // violation does that inside SQLite, so no read/check/write race is possible.
    if (error instanceof Error && /NOT NULL constraint failed:\s*attempts\.id/i.test(error.message)) {
      throw new AttemptError(409, '同じ識別番号で異なる記録が保存されています。連問は追加せず、未送信の記録を保持しています。');
    }
    throw error;
  }
  const ids = attempts.map(attempt => attempt.id);
  const placeholders = ids.map(() => '?').join(', ');
  const rows = await db.prepare(
    `SELECT id, question_id, rating, occurred_at, saved_at, selected_answer FROM attempts
     WHERE user_id = ? AND id IN (${placeholders})`,
  ).bind(userId, ...ids).all<Row>();
  const changes = await db.prepare(
    `SELECT id, attempt_id, rating, revision, changed_at FROM attempt_rating_changes
     WHERE user_id = ? AND attempt_id IN (${placeholders}) ORDER BY attempt_id ASC, revision ASC`,
  ).bind(userId, ...ids).all<ChangeRow>();
  const byId = new Map(rows.results.map(row => [row.id, row]));
  return attempts.map(attempt => {
    const row = byId.get(attempt.id);
    if (!row) throw new AttemptError(503, '連問の保存結果を確認できませんでした。同じ記録を再送してください。');
    if (!immutableMatches(row, attempt)) throw new AttemptError(409, '保存済みの記録が一致しません。未送信の記録を保持してください。');
    const history = changes.results.filter(change => change.attempt_id === row.id);
    const latest = history.at(-1);
    return {
      id: row.id, questionId: row.question_id, rating: latest?.rating ?? row.rating,
      occurredAt: row.occurred_at, savedAt: row.saved_at,
      ...(row.selected_answer === null ? {} : { selectedAnswer: row.selected_answer }),
      ...(latest ? {
        originalRating: row.rating, ratingRevision: latest.revision,
        ratingChanges: history.map(change => ({ id: change.id, rating: change.rating, changedAt: change.changed_at })),
      } : {}),
    };
  });
}
