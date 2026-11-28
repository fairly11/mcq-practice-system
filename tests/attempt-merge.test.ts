import assert from 'node:assert/strict';
import test from 'node:test';
import type { Attempt } from '../lib/model.ts';

const { mergeAttempts, compareAttempts } =
  await import(new URL('../lib/attempt-merge.ts', import.meta.url).href) as typeof import('../lib/attempt-merge');

const attempt = (id: string, fields: Partial<Attempt> = {}): Attempt => ({
  id, questionId: 'Q001', rating: '⚪︎', occurredAt: '2026-11-28T01:00:00.000Z',
  savedAt: '2026-11-28T01:00:01.000Z', selectedAnswer: 'e', ...fields,
});

test('refresh preserves existing history and separate practices of the same question', () => {
  const older = attempt('older', { occurredAt: '2026-11-27T01:00:00.000Z' });
  const recent = attempt('recent');
  const anotherQuestion = attempt('other', { questionId: 'Q005' });
  const merged = mergeAttempts([older, recent], [anotherQuestion]);
  assert.equal(merged.length, 3);
  assert.deepEqual(new Set(merged.map(item => item.id)), new Set(['older', 'recent', 'other']));
  assert.equal(merged.filter(item => item.questionId === 'Q001').length, 2);
  assert.deepEqual(mergeAttempts(merged, []), merged);
});

test('late GET and original POST replies cannot roll back a revised rating', () => {
  const original = attempt('same');
  const firstEdit = attempt('same', { rating: '△', ratingRevision: 1 });
  const secondEdit = attempt('same', { rating: '◎', ratingRevision: 2 });
  let merged = mergeAttempts([original], [secondEdit]);
  merged = mergeAttempts(merged, [firstEdit]);
  merged = mergeAttempts(merged, [original]);
  assert.deepEqual(merged, [secondEdit]);
  const thirdEdit = attempt('same', { rating: '×', ratingRevision: 3 });
  assert.deepEqual(mergeAttempts(merged, [thirdEdit]), [thirdEdit]);
});

test('the highest revision wins even when either input contains duplicate event ids', () => {
  const original = attempt('same');
  const revised = attempt('same', { rating: '△', ratingRevision: 3 });
  const stale = attempt('same', { rating: '×', ratingRevision: 1 });
  for (const [previous, incoming] of [
    [[revised, original], [stale]],
    [[original, revised], [stale]],
    [[original], [revised, stale]],
    [[stale], [original, revised]],
  ]) {
    assert.deepEqual(mergeAttempts(previous, incoming), [revised]);
  }
});

test('an equal revision prefers the incoming record, treating omitted revisions as zero', () => {
  const beforeReceipt = attempt('same', { savedAt: undefined });
  const receipt = attempt('same', { ratingRevision: 0 });
  assert.deepEqual(mergeAttempts([beforeReceipt], [receipt]), [receipt]);
  assert.deepEqual(mergeAttempts([receipt], [beforeReceipt]), [beforeReceipt]);
  const first = attempt('same', { rating: '△', ratingRevision: 2 });
  const incoming = attempt('same', { rating: '◎', ratingRevision: 2 });
  assert.deepEqual(mergeAttempts([first], [incoming]), [incoming]);
});

test('repeated delivery of the same event produces one unchanged practice', () => {
  const revised = attempt('same', { rating: '◎', ratingRevision: 2 });
  const other = attempt('other');
  const once = mergeAttempts([other], [revised]);
  assert.deepEqual(mergeAttempts(once, [revised, revised]), once);
  assert.equal(once.length, 2);
});

test('history is ordered by practice time, then save time, then id, regardless of rating revision', () => {
  const oldest = attempt('oldest', { occurredAt: '2026-11-27T01:00:00.000Z', ratingRevision: 20 });
  const unsaved = attempt('unsaved', { savedAt: undefined });
  const savedFirst = attempt('first', { savedAt: '2026-11-28T01:00:00.500Z' });
  const a = attempt('a');
  const b = attempt('b');
  const newest = attempt('newest', { occurredAt: '2026-11-28T02:00:00.000Z' });
  assert.deepEqual(mergeAttempts([newest, b, oldest], [a, savedFirst, unsaved]),
    [oldest, unsaved, savedFirst, a, b, newest]);
  assert.ok(compareAttempts(oldest, unsaved) < 0);
  assert.ok(compareAttempts(unsaved, savedFirst) < 0);
  assert.ok(compareAttempts(a, b) < 0);
  assert.equal(compareAttempts(a, { ...a, ratingRevision: 999 }), 0);
});

test('merging does not mutate arrays or overwrite the original attempt objects', () => {
  const original = Object.freeze(attempt('same'));
  const revised = Object.freeze(attempt('same', { rating: '△', ratingRevision: 1 }));
  const previous = [original];
  const incoming = [revised];
  Object.freeze(previous);
  Object.freeze(incoming);
  const merged = mergeAttempts(previous, incoming);
  assert.deepEqual(previous, [original]);
  assert.deepEqual(incoming, [revised]);
  assert.equal(original.rating, '⚪︎');
  assert.equal(merged[0], revised);
  assert.notEqual(merged, previous);
  assert.notEqual(merged, incoming);
});
