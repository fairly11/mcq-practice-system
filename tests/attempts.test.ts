import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import type { TestContext } from 'node:test';
import type { Attempt, Question, RatingChangeSubmission } from '../lib/model';

// A URL import lets Node run the TypeScript source directly without a bundler.
const { appendAttempt, appendRatingChange, AttemptError, readAttempts, validateAttempt, validateAttemptSubmission, validateRatingChange } =
  await import(new URL('../lib/attempt-service.ts', import.meta.url).href) as typeof import('../lib/attempt-service');

const migrationDirectory = new URL('../drizzle/', import.meta.url);
const migration = readdirSync(migrationDirectory).filter(name => name.endsWith('.sql')).sort()
  .map(name => readFileSync(new URL(name, migrationDirectory), 'utf8')).join('\n');
const now = Date.parse('2026-11-28T06:00:00.000Z');
const questionIds = new Set(['Q001', 'Q005']);
const questionData = JSON.parse(readFileSync(new URL('../data/questions.json', import.meta.url), 'utf8')) as Question[];
const questions = new Map(questionData.map(question => [question.id, question]));
const firstId = 'b3811ec0-c230-43f5-9c76-ea4c745e9a01';
const secondId = 'b3811ec0-c230-43f5-9c76-ea4c745e9a02';
const firstChangeId = 'b3811ec0-c230-43f5-9c76-ea4c745e9b01';
const secondChangeId = 'b3811ec0-c230-43f5-9c76-ea4c745e9b02';

function attempt(changes: Partial<Attempt> = {}): Attempt {
  return {
    id: firstId,
    questionId: 'Q001',
    rating: '△',
    occurredAt: '2026-11-28T04:30:00.000Z',
    selectedAnswer: 'b',
    ...changes,
  };
}

function ratingChange(changes: Partial<RatingChangeSubmission> = {}): RatingChangeSubmission {
  return { id: firstChangeId, attemptId: firstId, rating: '◎', expectedRevision: 0, ...changes };
}

// Execute the production SQL against actual SQLite, including its unique key.
function adapter(sqlite: DatabaseSync): D1Database {
  return {
    prepare(sql: string) {
      const statement = sqlite.prepare(sql);
      function bound(values: Array<string | number | null>) {
        return {
          bind(...nextValues: Array<string | number | null>) { return bound(nextValues); },
          async run() { return { success: true, meta: statement.run(...values) }; },
          async first() { return statement.get(...values) ?? null; },
          async all() { return { success: true, results: statement.all(...values) }; },
        };
      }
      return bound([]);
    },
  } as unknown as D1Database;
}

function setup(t: TestContext) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON');
  sqlite.exec(migration);
  t.after(() => sqlite.close());
  return { sqlite, db: adapter(sqlite) };
}

test('opening history or an explanation cannot create a practice record', async t => {
  const { db } = setup(t);
  assert.deepEqual(await readAttempts(db, 'owner'), []);
  assert.deepEqual(await readAttempts(db, 'owner'), []);
});

test('every repeated practice is retained, including repeats on the same day', async t => {
  const { db } = setup(t);
  const ratings = ['×', '△', '⚪︎', '◎'] as const;
  for (let index = 0; index < ratings.length; index++) {
    await appendAttempt(db, 'owner', attempt({
      id: `b3811ec0-c230-43f5-9c76-ea4c745e9a0${index + 1}`,
      rating: ratings[index],
      occurredAt: `2026-11-28T04:3${index}:00.000Z`,
    }));
  }
  const records = await readAttempts(db, 'owner');
  assert.equal(records.length, 4);
  assert.deepEqual(records.map(row => row.rating), ratings);
  assert.equal(records.at(-1)?.rating, '◎');
  assert.equal(records.at(-1)?.occurredAt, '2026-11-28T04:33:00.000Z');
  assert.ok(records.every(row => row.selectedAnswer === 'b' && Number.isFinite(Date.parse(row.savedAt!))));
});

test('retry after a lost response returns the original event without changing its timestamp', async t => {
  const { db } = setup(t);
  const original = await appendAttempt(db, 'owner', attempt());
  const retry = await appendAttempt(db, 'owner', attempt());
  assert.deepEqual(retry, original);
  assert.deepEqual(await readAttempts(db, 'owner'), [original]);
});

test('a readback failure after the insert can be retried without losing or duplicating the event', async t => {
  const { db } = setup(t);
  let failNextReadback = true;
  const unreliable = {
    prepare(sql: string) {
      const statement = db.prepare(sql);
      return {
        bind(...values: unknown[]) {
          const bound = statement.bind(...values);
          return {
            run: () => bound.run(),
            all: () => bound.all(),
            first: async () => {
              if (failNextReadback) {
                failNextReadback = false;
                throw new Error('Simulated connection loss after commit');
              }
              return bound.first();
            },
          };
        },
      };
    },
  } as unknown as D1Database;
  await assert.rejects(appendAttempt(unreliable, 'owner', attempt()), /connection loss/);
  const savedBeforeRetry = await readAttempts(db, 'owner');
  assert.equal(savedBeforeRetry.length, 1);
  const retried = await appendAttempt(unreliable, 'owner', attempt());
  assert.deepEqual(retried, savedBeforeRetry[0]);
  assert.deepEqual(await readAttempts(db, 'owner'), savedBeforeRetry);
});

test('simultaneous retries from multiple tabs do not duplicate an event', async t => {
  const { db } = setup(t);
  const saved = await Promise.all(Array.from({ length: 12 }, () => appendAttempt(db, 'owner', attempt())));
  assert.equal((await readAttempts(db, 'owner')).length, 1);
  saved.forEach(row => assert.deepEqual(row, saved[0]));
});

test('conflicting reuse of an event ID rejects changes and keeps the original intact', async t => {
  const { db } = setup(t);
  const original = await appendAttempt(db, 'owner', attempt());
  const changes: Partial<Attempt>[] = [
    { questionId: 'Q005' }, { rating: '◎' },
    { occurredAt: '2026-11-28T05:00:00.000Z' }, { selectedAnswer: 'e' },
  ];
  for (const change of changes) {
    await assert.rejects(appendAttempt(db, 'owner', attempt(change)),
      error => error instanceof AttemptError && error.status === 409);
    assert.deepEqual(await readAttempts(db, 'owner'), [original]);
  }
});

test('simultaneous conflicting requests retain exactly one complete original event', async t => {
  const { db } = setup(t);
  const results = await Promise.allSettled([
    appendAttempt(db, 'owner', attempt()),
    appendAttempt(db, 'owner', attempt({ rating: '◎' })),
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.filter(result => result.status === 'rejected').length, 1);
  const saved = await readAttempts(db, 'owner');
  assert.equal(saved.length, 1);
  assert.equal(saved[0].rating, '△');
});

test('records are scoped to the authenticated user even when event IDs match', async t => {
  const { db } = setup(t);
  const owner = await appendAttempt(db, 'owner', attempt());
  const another = await appendAttempt(db, 'another-user', attempt({ rating: '◎' }));
  assert.deepEqual(await readAttempts(db, 'owner'), [owner]);
  assert.deepEqual(await readAttempts(db, 'another-user'), [another]);
  assert.deepEqual(await readAttempts(db, 'unknown-user'), []);
});

test('an older offline attempt arriving later does not become the latest practice', async t => {
  const { db } = setup(t);
  await appendAttempt(db, 'owner', attempt({ id: secondId, occurredAt: '2026-11-28T05:00:00.000Z', rating: '◎' }));
  await appendAttempt(db, 'owner', attempt());
  const rows = await readAttempts(db, 'owner');
  assert.deepEqual(rows.map(row => row.id), [firstId, secondId]);
  assert.equal(rows.at(-1)?.rating, '◎');
});

test('same-time practices have a deterministic order by saved time and ID', async t => {
  const { db, sqlite } = setup(t);
  await appendAttempt(db, 'owner', attempt({ id: secondId }));
  await appendAttempt(db, 'owner', attempt());
  sqlite.prepare('UPDATE attempts SET saved_at = ?').run('2026-11-28T05:00:00.000Z');
  assert.deepEqual((await readAttempts(db, 'owner')).map(row => row.id), [firstId, secondId]);
});

test('saved records survive closing and reopening the database', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'mcq-practice-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'attempts.sqlite');
  const first = new DatabaseSync(path);
  first.exec(migration);
  const saved = await appendAttempt(adapter(first), 'owner', attempt());
  first.close();
  const reopened = new DatabaseSync(path);
  t.after(() => reopened.close());
  assert.deepEqual(await readAttempts(adapter(reopened), 'owner'), [saved]);
});

test('validation accepts all four results and canonicalizes timestamps and IDs', () => {
  for (const rating of ['◎', '⚪︎', '△', '×'] as const) {
    const input = attempt({ rating, id: firstId.toUpperCase(), occurredAt: '2026-11-28T13:30:00+09:00' });
    const saved = validateAttempt({ ...input, userId: 'untrusted-user', savedAt: 'forged' }, questionIds, now);
    assert.deepEqual(saved, attempt({ rating }));
    assert.equal('userId' in saved, false);
    assert.equal('savedAt' in saved, false);
  }
});

test('historical attempts are accepted without an exam-specific start year', () => {
  for (const occurredAt of ['1970-01-01T00:00:00.000Z', '2020-04-01T09:00:00.000Z']) {
    assert.equal(validateAttempt(attempt({ occurredAt }), questionIds, now).occurredAt, occurredAt);
  }
});

test('validation rejects unattempted status, unknown questions, malformed values and bad device clocks', () => {
  const invalid = [
    null, [], {},
    { ...attempt(), rating: '未演習' },
    { ...attempt(), rating: '正解' },
    { ...attempt(), questionId: 'Q999' },
    { ...attempt(), id: 'arbitrary-id' },
    { ...attempt(), occurredAt: 'not-a-date' },
    { ...attempt(), occurredAt: '1969-12-31T23:59:59.999Z' },
    { ...attempt(), occurredAt: '2026-11-28T06:05:00.001Z' },
    { ...attempt(), selectedAnswer: 'a'.repeat(201) },
    { ...attempt(), selectedAnswer: 42 },
  ];
  for (const value of invalid) {
    assert.throws(() => validateAttempt(value, questionIds, now),
      error => error instanceof AttemptError && error.status === 400);
  }
});

test('empty or absent answer notes retain their exact distinct values on retry', async t => {
  const { db } = setup(t);
  const withoutNote = attempt({ selectedAnswer: undefined });
  const emptyNote = attempt({ id: secondId, selectedAnswer: '' });
  const first = await appendAttempt(db, 'owner', withoutNote);
  const second = await appendAttempt(db, 'owner', emptyNote);
  assert.equal('selectedAnswer' in first, false);
  assert.equal(second.selectedAnswer, '');
  assert.deepEqual(await appendAttempt(db, 'owner', withoutNote), first);
  assert.deepEqual(await appendAttempt(db, 'owner', emptyNote), second);
});

test('automatic submissions derive correct and incorrect ratings from the answer on the server', async t => {
  const { db } = setup(t);
  const correct = validateAttemptSubmission({
    ...attempt({ selectedAnswer: 'e', rating: '×' }), gradingMode: 'automatic', correct: false,
  }, questions, now);
  const incorrect = validateAttemptSubmission({
    ...attempt({ id: secondId, selectedAnswer: 'a', rating: '◎' }), gradingMode: 'automatic', correct: true,
  }, questions, now);
  assert.equal(correct.rating, '⚪︎');
  assert.equal(incorrect.rating, '×');
  assert.equal('gradingMode' in correct, false);
  assert.equal('correct' in correct, false);
  await appendAttempt(db, 'owner', correct);
  await appendAttempt(db, 'owner', incorrect);
  assert.deepEqual((await readAttempts(db, 'owner')).map(row => row.rating), ['⚪︎', '×']);
});

test('automatic grading does not require a client-supplied rating and stores its normalized answer', async t => {
  const { db } = setup(t);
  const submission = { ...attempt({ selectedAnswer: ' E ' }), gradingMode: 'automatic' } as Record<string, unknown>;
  delete submission.rating;
  const validated = validateAttemptSubmission(submission, questions, now);
  assert.equal(validated.rating, '⚪︎');
  assert.equal(validated.selectedAnswer, 'e');
  const stored = await appendAttempt(db, 'owner', validated);
  assert.equal(stored.selectedAnswer, 'e');
});

test('invalid and incomplete automatic answers cannot create a record', async t => {
  const { db } = setup(t);
  const invalidAnswers = [
    { selectedAnswer: undefined },
    { selectedAnswer: '' },
    { selectedAnswer: '   ' },
    { selectedAnswer: 'z' },
    { questionId: 'Q002', selectedAnswer: 'c' },
    { questionId: 'Q002', selectedAnswer: 'a,b,c' },
    { questionId: 'Q004', selectedAnswer: 'not-a-number' },
  ];
  for (const change of invalidAnswers) {
    await assert.rejects(async () => {
      const validated = validateAttemptSubmission({
        ...attempt(), ...change, gradingMode: 'automatic',
      }, questions, now);
      await appendAttempt(db, 'owner', validated);
    }, error => error instanceof AttemptError && error.status === 400);
    assert.deepEqual(await readAttempts(db, 'owner'), []);
  }
});

test('automatic multiple-choice and decimal answers use the original answer format correctly', () => {
  const multiple = validateAttemptSubmission({
    ...attempt({ questionId: 'Q002', selectedAnswer: 'd,c' }), gradingMode: 'automatic',
  }, questions, now);
  assert.equal(multiple.rating, '⚪︎');
  assert.equal(multiple.selectedAnswer, 'c,d');
  const decimal = validateAttemptSubmission({
    ...attempt({ questionId: 'Q004', selectedAnswer: '0.38' }), gradingMode: 'automatic',
  }, questions, now);
  assert.equal(decimal.rating, '⚪︎');
  assert.equal(decimal.selectedAnswer, '0.38');
});

test('retrying an automatic submission is idempotent after server normalization', async t => {
  const { db } = setup(t);
  const submission = { ...attempt({ selectedAnswer: ' E ', rating: '×' }), gradingMode: 'automatic' };
  const first = await appendAttempt(db, 'owner', validateAttemptSubmission(submission, questions, now));
  const second = await appendAttempt(db, 'owner', validateAttemptSubmission(submission, questions, now));
  assert.deepEqual(second, first);
  assert.deepEqual(await readAttempts(db, 'owner'), [first]);
});

test('legacy manual records and queued manual submissions retain their ratings and notes', async t => {
  const { db } = setup(t);
  const legacy = attempt({ rating: '◎', selectedAnswer: '選択理由のメモ' });
  const previous = await appendAttempt(db, 'owner', legacy);
  const queued = validateAttemptSubmission(legacy, questions, now);
  assert.deepEqual(queued, legacy);
  assert.deepEqual(await appendAttempt(db, 'owner', queued), previous);
  const automatic = validateAttemptSubmission({
    ...attempt({ id: secondId, selectedAnswer: 'a' }), gradingMode: 'automatic',
  }, questions, now);
  await appendAttempt(db, 'owner', automatic);
  const all = await readAttempts(db, 'owner');
  assert.equal(all.length, 2);
  assert.deepEqual(all.find(row => row.id === previous.id), previous);
  assert.equal(all.find(row => row.id === secondId)?.rating, '×');
  for (const rating of ['◎', '⚪︎', '△', '×'] as const) {
    assert.equal(validateAttemptSubmission(attempt({ rating }), questions, now).rating, rating);
  }
});

test('submission validation rejects unknown grading modes and unknown question IDs', () => {
  for (const gradingMode of [null, '', 'manual', 'auto', true, {}]) {
    assert.throws(() => validateAttemptSubmission({ ...attempt(), gradingMode }, questions, now),
      error => error instanceof AttemptError && error.status === 400);
  }
  assert.throws(() => validateAttemptSubmission({
    ...attempt({ questionId: 'Q999', selectedAnswer: 'a' }), gradingMode: 'automatic',
  }, questions, now), error => error instanceof AttemptError && error.status === 400);
});

test('changing a rating keeps the original attempt, answer, date and practice count', async t => {
  const { db, sqlite } = setup(t);
  const original = await appendAttempt(db, 'owner', attempt({ rating: '×' }));
  const rawBefore = sqlite.prepare('SELECT * FROM attempts').get();
  const startedAt = Date.now();
  const changed = await appendRatingChange(db, 'owner', ratingChange());
  assert.equal(changed.rating, '◎');
  assert.equal(changed.originalRating, '×');
  assert.equal(changed.ratingRevision, 1);
  assert.equal(changed.id, original.id);
  assert.equal(changed.occurredAt, original.occurredAt);
  assert.equal(changed.savedAt, original.savedAt);
  assert.equal(changed.selectedAnswer, original.selectedAnswer);
  assert.equal(changed.ratingChanges?.length, 1);
  assert.equal(changed.ratingChanges?.[0].id, firstChangeId);
  assert.equal(changed.ratingChanges?.[0].rating, '◎');
  assert.ok(Date.parse(changed.ratingChanges![0].changedAt) >= startedAt);
  assert.ok(Date.parse(changed.ratingChanges![0].changedAt) <= Date.now());
  assert.deepEqual(sqlite.prepare('SELECT * FROM attempts').get(), rawBefore);
  assert.deepEqual(await readAttempts(db, 'owner'), [changed]);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM attempts').get()?.n, 1);
});

test('multiple corrections preserve every rating change without creating more practices', async t => {
  const { db } = setup(t);
  await appendAttempt(db, 'owner', attempt({ rating: '⚪︎' }));
  await appendRatingChange(db, 'owner', ratingChange());
  const changed = await appendRatingChange(db, 'owner', ratingChange({ id: secondChangeId, expectedRevision: 1, rating: '△' }));
  assert.equal(changed.rating, '△');
  assert.equal(changed.originalRating, '⚪︎');
  assert.equal(changed.ratingRevision, 2);
  assert.deepEqual(changed.ratingChanges?.map(change => change.rating), ['◎', '△']);
  assert.deepEqual(await readAttempts(db, 'owner'), [changed]);
});

test('an old rating-change retry acknowledges the event and returns the newest rating', async t => {
  const { db, sqlite } = setup(t);
  await appendAttempt(db, 'owner', attempt());
  const first = await appendRatingChange(db, 'owner', ratingChange());
  assert.deepEqual(await appendRatingChange(db, 'owner', ratingChange()), first);
  const latest = await appendRatingChange(db, 'owner', ratingChange({ id: secondChangeId, expectedRevision: 1, rating: '×' }));
  const staleRetry = await appendRatingChange(db, 'owner', ratingChange());
  assert.deepEqual(staleRetry, latest);
  assert.equal(staleRetry.rating, '×');
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM attempt_rating_changes').get()?.n, 2);
});

test('delayed initial POST retries compare against the original rating and return corrected state', async t => {
  const { db } = setup(t);
  const submission = { ...attempt({ selectedAnswer: 'e' }), gradingMode: 'automatic' };
  const initial = validateAttemptSubmission(submission, questions, now);
  assert.equal(initial.rating, '⚪︎');
  await appendAttempt(db, 'owner', initial);
  const corrected = await appendRatingChange(db, 'owner', ratingChange({ rating: '△' }));
  const retried = await appendAttempt(db, 'owner', validateAttemptSubmission(submission, questions, now));
  assert.deepEqual(retried, corrected);
  assert.equal((await readAttempts(db, 'owner')).length, 1);
  await assert.rejects(appendAttempt(db, 'owner', { ...initial, selectedAnswer: 'a' }),
    error => error instanceof AttemptError && error.status === 409);
  assert.deepEqual(await readAttempts(db, 'owner'), [corrected]);
});

test('a stale expected revision is rejected instead of overwriting a newer correction', async t => {
  const { db, sqlite } = setup(t);
  await appendAttempt(db, 'owner', attempt());
  const latest = await appendRatingChange(db, 'owner', ratingChange());
  await assert.rejects(appendRatingChange(db, 'owner', ratingChange({ id: secondChangeId, rating: '×', expectedRevision: 0 })),
    error => error instanceof AttemptError && error.status === 409);
  assert.deepEqual(await readAttempts(db, 'owner'), [latest]);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM attempt_rating_changes').get()?.n, 1);
});

test('concurrent corrections based on the same revision cannot both win', async t => {
  const { db, sqlite } = setup(t);
  await appendAttempt(db, 'owner', attempt());
  const results = await Promise.allSettled([
    appendRatingChange(db, 'owner', ratingChange()),
    appendRatingChange(db, 'owner', ratingChange({ id: secondChangeId, rating: '×' })),
  ]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  const failed = results.find(result => result.status === 'rejected') as PromiseRejectedResult;
  assert.ok(failed.reason instanceof AttemptError);
  assert.equal(failed.reason.status, 409);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM attempt_rating_changes').get()?.n, 1);
  assert.equal((await readAttempts(db, 'owner'))[0].ratingRevision, 1);
});

test('same-ID concurrent correction retries append only one event', async t => {
  const { db, sqlite } = setup(t);
  await appendAttempt(db, 'owner', attempt());
  const results = await Promise.all(Array.from({ length: 8 }, () => appendRatingChange(db, 'owner', ratingChange())));
  results.forEach(result => assert.deepEqual(result, results[0]));
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM attempt_rating_changes').get()?.n, 1);
});

test('reusing a correction ID with a changed payload conflicts without changing either practice', async t => {
  const { db } = setup(t);
  await appendAttempt(db, 'owner', attempt());
  await appendAttempt(db, 'owner', attempt({ id: secondId }));
  await appendRatingChange(db, 'owner', ratingChange());
  const before = await readAttempts(db, 'owner');
  const changes: Partial<RatingChangeSubmission>[] = [
    { rating: '×' }, { attemptId: secondId }, { expectedRevision: 1 },
  ];
  for (const change of changes) {
    await assert.rejects(appendRatingChange(db, 'owner', ratingChange(change)),
      error => error instanceof AttemptError && error.status === 409);
    assert.deepEqual(await readAttempts(db, 'owner'), before);
  }
});

test('rating corrections are isolated by authenticated user even with identical IDs', async t => {
  const { db, sqlite } = setup(t);
  await appendAttempt(db, 'owner', attempt());
  await appendAttempt(db, 'another-user', attempt());
  const owner = await appendRatingChange(db, 'owner', ratingChange());
  const other = await appendRatingChange(db, 'another-user', ratingChange({ rating: '×' }));
  assert.deepEqual(await readAttempts(db, 'owner'), [owner]);
  assert.deepEqual(await readAttempts(db, 'another-user'), [other]);
  await assert.rejects(appendRatingChange(db, 'unknown-user', ratingChange()),
    error => error instanceof AttemptError && error.status === 404);
  assert.deepEqual(await readAttempts(db, 'unknown-user'), []);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM attempt_rating_changes').get()?.n, 2);
});

test('changing an older practice does not change which practice happened last', async t => {
  const { db } = setup(t);
  await appendAttempt(db, 'owner', attempt());
  const latest = await appendAttempt(db, 'owner', attempt({ id: secondId, occurredAt: '2026-11-28T05:00:00.000Z', rating: '×' }));
  await appendRatingChange(db, 'owner', ratingChange());
  const rows = await readAttempts(db, 'owner');
  assert.equal(rows.length, 2);
  assert.equal(rows[0].rating, '◎');
  assert.deepEqual(rows[1], latest);
});

test('missing practices cannot acquire orphaned rating changes', async t => {
  const { db, sqlite } = setup(t);
  await assert.rejects(appendRatingChange(db, 'owner', ratingChange()),
    error => error instanceof AttemptError && error.status === 404);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM attempt_rating_changes').get()?.n, 0);
  assert.deepEqual(await readAttempts(db, 'owner'), []);
});

test('rating-change validation rejects unattempted status and invalid revisions and ignores client timestamps', () => {
  const invalid = [
    null, [], {}, { ...ratingChange(), id: 'invalid' },
    { ...ratingChange(), attemptId: 'invalid' }, { ...ratingChange(), rating: '未演習' },
    ...[-1, 0.1, NaN, Infinity, Number.MAX_SAFE_INTEGER, '1', undefined].map(expectedRevision => ({ ...ratingChange(), expectedRevision })),
  ];
  for (const value of invalid) {
    assert.throws(() => validateRatingChange(value), error => error instanceof AttemptError && error.status === 400);
  }
  assert.deepEqual(validateRatingChange({
    ...ratingChange(), id: firstChangeId.toUpperCase(), attemptId: firstId.toUpperCase(),
    changedAt: '2000-01-01T00:00:00Z', userId: 'forged',
  }), ratingChange());
});

test('applying the new migration preserves existing attempt rows and their schema', async t => {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  sqlite.exec('PRAGMA foreign_keys = ON');
  sqlite.exec(readFileSync(new URL('../drizzle/0000_charming_ken_ellis.sql', import.meta.url), 'utf8'));
  sqlite.prepare('INSERT INTO attempts (user_id, id, question_id, rating, occurred_at, saved_at, selected_answer) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run('owner', firstId, 'Q001', '⚪︎', '2026-11-28T04:30:00.000Z', '2026-11-28T04:30:01.000Z', 'e');
  const rowBefore = sqlite.prepare('SELECT * FROM attempts').get();
  const schemaBefore = sqlite.prepare('PRAGMA table_info(attempts)').all();
  sqlite.exec(readFileSync(new URL('../drizzle/0001_mean_cerise.sql', import.meta.url), 'utf8'));
  assert.deepEqual(sqlite.prepare('SELECT * FROM attempts').get(), rowBefore);
  assert.deepEqual(sqlite.prepare('PRAGMA table_info(attempts)').all(), schemaBefore);
  const db = adapter(sqlite);
  const rows = await readAttempts(db, 'owner');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].rating, '⚪︎');
  assert.equal(rows[0].ratingRevision, undefined);
  const changed = await appendRatingChange(db, 'owner', ratingChange());
  assert.equal(changed.originalRating, '⚪︎');
  assert.deepEqual(sqlite.prepare('SELECT * FROM attempts').get(), rowBefore);
});

test('a correction saved before a readback failure is recovered by retrying the same change ID', async t => {
  const { db, sqlite } = setup(t);
  await appendAttempt(db, 'owner', attempt());
  let failNextReadback = true;
  const unreliable = {
    prepare(sql: string) {
      const statement = db.prepare(sql);
      return {
        bind(...values: unknown[]) {
          const bound = statement.bind(...values);
          return {
            run: () => bound.run(),
            all: () => bound.all(),
            first: async () => {
              if (failNextReadback) {
                failNextReadback = false;
                throw new Error('Simulated correction readback failure');
              }
              return bound.first();
            },
          };
        },
      };
    },
  } as unknown as D1Database;
  await assert.rejects(appendRatingChange(unreliable, 'owner', ratingChange()), /readback failure/);
  const beforeRetry = await readAttempts(db, 'owner');
  assert.equal(beforeRetry[0].ratingRevision, 1);
  const retried = await appendRatingChange(unreliable, 'owner', ratingChange());
  assert.deepEqual(retried, beforeRetry[0]);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM attempt_rating_changes').get()?.n, 1);
});

test('original attempts and their correction history survive reopening the database', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'mcq-practice-correction-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'attempts.sqlite');
  const first = new DatabaseSync(path);
  first.exec(migration);
  const db = adapter(first);
  await appendAttempt(db, 'owner', attempt({ rating: '×' }));
  await appendRatingChange(db, 'owner', ratingChange());
  const changed = await appendRatingChange(db, 'owner', ratingChange({ id: secondChangeId, rating: '△', expectedRevision: 1 }));
  first.close();
  const reopened = new DatabaseSync(path);
  t.after(() => reopened.close());
  assert.deepEqual(await readAttempts(adapter(reopened), 'owner'), [changed]);
  assert.equal(reopened.prepare('SELECT rating FROM attempts').get()?.rating, '×');
});
