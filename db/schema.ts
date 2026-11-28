import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, primaryKey, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

// An attempt is an immutable event. Repeated practice always adds another row.
export const attempts = sqliteTable('attempts', {
  userId: text('user_id').notNull(),
  id: text('id').notNull(),
  questionId: text('question_id').notNull(),
  rating: text('rating').notNull(),
  occurredAt: text('occurred_at').notNull(),
  savedAt: text('saved_at').notNull(),
  selectedAnswer: text('selected_answer'),
}, table => [
  primaryKey({ columns: [table.userId, table.id] }),
  index('attempts_user_question_time').on(table.userId, table.questionId, table.occurredAt),
]);

// Rating corrections are separate immutable events. The answer and the first
// grading result remain in attempts, and changing a rating adds no practice.
export const attemptRatingChanges = sqliteTable('attempt_rating_changes', {
  userId: text('user_id').notNull(),
  id: text('id').notNull(),
  attemptId: text('attempt_id').notNull(),
  rating: text('rating').notNull(),
  revision: integer('revision').notNull(),
  changedAt: text('changed_at').notNull(),
}, table => [
  primaryKey({ columns: [table.userId, table.id] }),
  uniqueIndex('attempt_rating_changes_user_attempt_revision').on(table.userId, table.attemptId, table.revision),
  foreignKey({ columns: [table.userId, table.attemptId], foreignColumns: [attempts.userId, attempts.id] }),
  check('attempt_rating_changes_positive_revision', sql`${table.revision} > 0`),
  check('attempt_rating_changes_valid_rating', sql`${table.rating} IN ('◎', '⚪︎', '△', '×')`),
]);
