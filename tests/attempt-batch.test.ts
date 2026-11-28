import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import type { TestContext } from 'node:test';
import type { Attempt, Question } from '../lib/model';

const { appendAttemptBatch, validateAttemptBatchSubmission } = await import(new URL('../lib/attempt-batch-service.ts', import.meta.url).href) as typeof import('../lib/attempt-batch-service');
const { appendAttempt, appendRatingChange, AttemptError, readAttempts } = await import(new URL('../lib/attempt-service.ts', import.meta.url).href) as typeof import('../lib/attempt-service');
const questions = new Map((JSON.parse(readFileSync(new URL('../data/questions.json', import.meta.url), 'utf8')) as Question[]).map(question => [question.id, question]));
const groups = JSON.parse(readFileSync(new URL('../data/linked-question-groups.json', import.meta.url), 'utf8')) as { questionIds: string[] }[];
const migrationDirectory = new URL('../drizzle/', import.meta.url);
const migration = readdirSync(migrationDirectory).filter(name => name.endsWith('.sql')).sort()
  .map(name => readFileSync(new URL(name, migrationDirectory), 'utf8')).join('\n');
const now = Date.parse('2026-11-28T06:00:00.000Z');
const timestamp = '2026-11-28T05:59:00.000Z';
const uuid = (index: number) => `b3811ec0-c230-43f5-9c76-${index.toString(16).padStart(12, '0')}`;

function submissions(ids = ['Q006', 'Q007']) {
  return ids.map((questionId, index) => ({
    id: uuid(index + 1), questionId, rating: '×', occurredAt: timestamp,
    selectedAnswer: questions.get(questionId)!.answer, gradingMode: 'automatic',
  }));
}
function validated(ids?: string[]) { return validateAttemptBatchSubmission({ attempts: submissions(ids) }, questions, now); }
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
function status(code: number) { return (error: unknown) => error instanceof AttemptError && error.status === code; }

test('both complete sample linked groups are graded and returned in source order', () => {
  for (const group of groups) {
    const values = submissions(group.questionIds).reverse();
    const attempts = validateAttemptBatchSubmission({ attempts: values }, questions, now);
    assert.deepEqual(attempts.map(attempt => attempt.questionId), group.questionIds);
    assert.ok(attempts.every(attempt => attempt.rating === '⚪︎'));
    assert.ok(attempts.every(attempt => attempt.occurredAt === timestamp));
  }
});

test('an incorrect selected answer is graded on the server instead of trusting its rating', () => {
  const values = submissions();
  values[0].selectedAnswer = 'a';
  values[0].rating = '◎';
  const attempts = validateAttemptBatchSubmission({ attempts: values }, questions, now);
  assert.equal(attempts[0].rating, '×');
  assert.equal(attempts[1].rating, '⚪︎');
});

test('partial, mixed, duplicate, oversized and nonautomatic batches are rejected before storage', () => {
  const pair = submissions();
  const triple = submissions(['Q008', 'Q009', 'Q010']);
  const cases: unknown[] = [
    null, [], {}, { attempts: pair.slice(0, 1) }, { attempts: triple.slice(0, 2) },
    { attempts: [...pair, ...pair] }, { attempts: [pair[0], { ...pair[1], id: pair[0].id }] },
    { attempts: [pair[0], { ...pair[1], questionId: pair[0].questionId }] },
    { attempts: [pair[0], { ...pair[1], questionId: 'Q008' }] },
    { attempts: submissions(['Q001', 'Q005']) },
    { attempts: [pair[0], { ...pair[1], gradingMode: undefined }] },
    { attempts: [pair[0], { ...pair[1], gradingMode: 'manual' }] },
    { attempts: [pair[0], { ...pair[1], selectedAnswer: '' }] },
    { attempts: [pair[0], { ...pair[1], selectedAnswer: 'a,b' }] },
    { attempts: [pair[0], { ...pair[1], occurredAt: '2026-11-28T05:58:00.000Z' }] },
    { attempts: [pair[0], { ...pair[1], id: 'not-an-id' }] },
  ];
  for (const value of cases) assert.throws(() => validateAttemptBatchSubmission(value, questions, now), status(400));
});

test('equivalent time-zone representations normalize to the same batch practice time', () => {
  const values = submissions();
  values[1].occurredAt = '2026-11-28T14:59:00+09:00';
  assert.ok(validateAttemptBatchSubmission({ attempts: values }, questions, now).every(attempt => attempt.occurredAt === timestamp));
});

test('a complete linked batch creates one record per question with shared timestamps', async t => {
  const { db } = setup(t);
  const saved = await appendAttemptBatch(db, 'owner', validated());
  assert.equal(saved.length, 2);
  assert.equal(saved[0].savedAt, saved[1].savedAt);
  assert.equal(saved[0].occurredAt, saved[1].occurredAt);
  assert.deepEqual((await readAttempts(db, 'owner')).map(attempt => attempt.id).sort(), saved.map(attempt => attempt.id).sort());
});

test('a three-question batch is also atomic and retains all distinct answers', async t => {
  const { db } = setup(t);
  const source = validated(['Q008', 'Q009', 'Q010']);
  const saved = await appendAttemptBatch(db, 'owner', source);
  assert.deepEqual(saved.map(attempt => attempt.selectedAnswer), source.map(attempt => attempt.selectedAnswer));
  assert.equal((await readAttempts(db, 'owner')).length, 3);
});

test('same batch retries do not add practices or replace the original save time', async t => {
  const { db } = setup(t);
  const first = await appendAttemptBatch(db, 'owner', validated());
  const second = await appendAttemptBatch(db, 'owner', validated());
  assert.deepEqual(second, first);
  assert.equal((await readAttempts(db, 'owner')).length, 2);
});

test('retry after confidence changes returns the newest rating without overwriting originals', async t => {
  const { db } = setup(t);
  const source = validated();
  await appendAttemptBatch(db, 'owner', source);
  await appendRatingChange(db, 'owner', { id: uuid(10), attemptId: source[0].id, rating: '◎', expectedRevision: 0 });
  await appendRatingChange(db, 'owner', { id: uuid(11), attemptId: source[0].id, rating: '△', expectedRevision: 1 });
  const retry = await appendAttemptBatch(db, 'owner', source);
  assert.equal(retry[0].rating, '△');
  assert.equal(retry[0].originalRating, '⚪︎');
  assert.equal(retry[0].ratingRevision, 2);
  assert.deepEqual(retry[0].ratingChanges?.map(change => change.rating), ['◎', '△']);
  assert.equal(retry[1].rating, '⚪︎');
  assert.equal((await readAttempts(db, 'owner')).length, 2);
});

test('a conflicting later UUID rolls back an earlier new row in the same INSERT', async t => {
  const { db } = setup(t);
  const source = validated();
  const original = await appendAttempt(db, 'owner', { ...source[1], rating: '×', selectedAnswer: 'a' });
  await assert.rejects(appendAttemptBatch(db, 'owner', source), status(409));
  assert.deepEqual(await readAttempts(db, 'owner'), [original]);
});

test('every immutable-field conflict aborts the entire batch', async t => {
  for (const mutation of [
    { questionId: 'Q008' }, { rating: '△' as const }, { selectedAnswer: 'a' },
    { occurredAt: '2026-11-28T05:58:00.000Z' },
  ]) {
    const { db } = setup(t);
    const source = validated();
    const existing = await appendAttempt(db, 'owner', { ...source[1], ...mutation });
    await assert.rejects(appendAttemptBatch(db, 'owner', source), status(409));
    assert.deepEqual(await readAttempts(db, 'owner'), [existing]);
  }
});

test('a matching pre-existing member can be safely completed by a full batch retry', async t => {
  const { db } = setup(t);
  const source = validated();
  const first = await appendAttempt(db, 'owner', source[0]);
  const result = await appendAttemptBatch(db, 'owner', source);
  assert.deepEqual(result[0], first);
  assert.equal((await readAttempts(db, 'owner')).length, 2);
});

test('a database failure in the second member leaves neither member stored', async t => {
  const { sqlite, db } = setup(t);
  sqlite.exec("CREATE TRIGGER fail_second BEFORE INSERT ON attempts WHEN NEW.question_id = 'Q007' BEGIN SELECT RAISE(ABORT, 'simulated storage failure'); END");
  await assert.rejects(appendAttemptBatch(db, 'owner', validated()), /simulated storage failure/);
  assert.deepEqual(await readAttempts(db, 'owner'), []);
});

test('simultaneous identical requests save the group once', async t => {
  const { db } = setup(t);
  const [a, b] = await Promise.all([appendAttemptBatch(db, 'owner', validated()), appendAttemptBatch(db, 'owner', validated())]);
  assert.deepEqual(a, b);
  assert.equal((await readAttempts(db, 'owner')).length, 2);
});

test('simultaneous conflicting groups retain one complete group', async t => {
  const { db } = setup(t);
  const a = validated();
  const b = a.map(attempt => ({ ...attempt, rating: '×' as const, selectedAnswer: 'a' }));
  const result = await Promise.allSettled([appendAttemptBatch(db, 'owner', a), appendAttemptBatch(db, 'owner', b)]);
  assert.equal(result.filter(item => item.status === 'fulfilled').length, 1);
  const stored = await readAttempts(db, 'owner');
  assert.equal(stored.length, 2);
  assert.ok(stored.every(attempt => attempt.rating === '⚪︎'));
});

test('users can reuse the same event IDs without reading or changing each other', async t => {
  const { db } = setup(t);
  const a = validated();
  const b = a.map(attempt => ({ ...attempt, rating: '×' as const, selectedAnswer: 'a' }));
  await appendAttemptBatch(db, 'owner', a);
  await appendAttemptBatch(db, 'other', b);
  assert.ok((await readAttempts(db, 'owner')).every(attempt => attempt.rating === '⚪︎'));
  assert.ok((await readAttempts(db, 'other')).every(attempt => attempt.rating === '×'));
});

test('lost response after the atomic write is safely retried with the original IDs', async t => {
  const { db } = setup(t);
  let loseResponse = true;
  const unreliable = {
    prepare(sql: string) {
      const statement = db.prepare(sql);
      return { bind(...values: unknown[]) {
        const bound = statement.bind(...values);
        return {
          all: () => bound.all(),
          run: async () => { const result = await bound.run(); if (loseResponse) { loseResponse = false; throw new Error('lost response'); } return result; },
        };
      } };
    },
  } as unknown as D1Database;
  await assert.rejects(appendAttemptBatch(unreliable, 'owner', validated()), /lost response/);
  const stored = await readAttempts(db, 'owner');
  const retried = await appendAttemptBatch(db, 'owner', validated());
  assert.equal(stored.length, 2);
  assert.deepEqual(retried, stored);
});

test('a failed readback preserves all committed rows and retry remains idempotent', async t => {
  const { db } = setup(t);
  const unreliable = {
    prepare(sql: string) {
      const statement = db.prepare(sql);
      return { bind(...values: unknown[]) {
        const bound = statement.bind(...values);
        return { run: () => bound.run(), all: async () => { throw new Error('readback unavailable'); } };
      } };
    },
  } as unknown as D1Database;
  await assert.rejects(appendAttemptBatch(unreliable, 'owner', validated()), /readback unavailable/);
  const stored = await readAttempts(db, 'owner');
  const retried = await appendAttemptBatch(db, 'owner', validated());
  assert.deepEqual(retried, stored);
  assert.equal(retried.length, 2);
});

test('stored batches survive closing and reopening the database', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'mcq-batch-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, 'records.sqlite');
  const first = new DatabaseSync(file);
  first.exec(migration);
  const saved = await appendAttemptBatch(adapter(first), 'owner', validated());
  first.close();
  const second = new DatabaseSync(file);
  t.after(() => second.close());
  assert.deepEqual(await readAttempts(adapter(second), 'owner'), saved);
});
