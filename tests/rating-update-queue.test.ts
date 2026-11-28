import assert from 'node:assert/strict';
import test from 'node:test';
import type { Attempt } from '../lib/model';
import type { PendingRating } from '../lib/rating-update-queue';
import { ATTEMPT_USER_HEADER } from '../lib/attempt-user-header.ts';

const { sendQueuedRating } = await import(new URL('../lib/rating-update-queue.ts', import.meta.url).href) as typeof import('../lib/rating-update-queue');
const change: PendingRating = {
  id: 'c2dbe40d-fefb-451d-a374-80095a2a0b01',
  attemptId: 'c2dbe40d-fefb-451d-a374-80095a2a0a01',
  questionId: 'Q006', rating: '◎', expectedRevision: 0,
};
const savedAttempt: Attempt = {
  id: change.attemptId, questionId: change.questionId, rating: '◎', originalRating: '⚪︎', ratingRevision: 1,
  occurredAt: '2026-11-28T09:00:00.000Z', savedAt: '2026-11-28T09:00:01.000Z', selectedAnswer: 'b',
};
const prefix = (userId: string) => `mcq-practice:rating-updates:${userId}:${change.id}`;

function setup() {
  const values = new Map([[prefix('owner'), JSON.stringify(change)], [prefix('other'), 'other account record']]);
  const writes: string[] = [];
  const removed: string[] = [];
  const saved: Attempt[] = [];
  const storage = {
    setItem(key: string, value: string) { writes.push(key); values.set(key, value); },
    removeItem(key: string) { removed.push(key); values.delete(key); },
  };
  return { values, writes, removed, saved, storage, onSaved: (attempt: Attempt) => saved.push(attempt) };
}

test('rating PATCH includes the originating page user and acknowledges only that user queue', async () => {
  const state = setup();
  const result = await sendQueuedRating('owner', change, { ...state, fetcher: async (input, init) => {
    assert.equal(input, '/api/attempts');
    assert.equal(init?.method, 'PATCH');
    assert.equal(new Headers(init?.headers).get(ATTEMPT_USER_HEADER), 'owner');
    assert.deepEqual(JSON.parse(String(init?.body)), { id: change.id, attemptId: change.attemptId, rating: change.rating, expectedRevision: 0 });
    return Response.json({ attempt: savedAttempt });
  } });
  assert.equal(result.status, 'saved');
  assert.deepEqual(state.saved, [savedAttempt]);
  assert.deepEqual(state.removed, [prefix('owner')]);
  assert.equal(state.values.get(prefix('other')), 'other account record');
});

test('account_changed 409 preserves the exact event without treating it as an obsolete rating conflict', async () => {
  const state = setup();
  const original = state.values.get(prefix('owner'));
  for (let retry = 0; retry < 2; retry++) {
    const result = await sendQueuedRating('owner', change, { ...state, fetcher: async (_input, init) => {
      assert.equal(new Headers(init?.headers).get(ATTEMPT_USER_HEADER), 'owner');
      return Response.json({ code: 'account_changed', error: 'ログイン中のアカウントが変わりました。' }, { status: 409 });
    } });
    assert.equal(result.status, 'account_changed');
    assert.equal(result.message, 'ログイン中のアカウントが変わりました。');
  }
  assert.equal(state.values.get(prefix('owner')), original);
  assert.equal(state.values.get(prefix('other')), 'other account record');
  assert.deepEqual(state.writes, []);
  assert.deepEqual(state.removed, []);
  assert.deepEqual(state.saved, []);
});

test('a revision conflict still preserves the change and marks it for existing conflict resolution', async () => {
  const state = setup();
  const result = await sendQueuedRating('owner', change, { ...state,
    fetcher: async () => Response.json({ error: '変更済みです。' }, { status: 409 }),
  });
  assert.equal(result.status, 'conflict');
  assert.deepEqual(JSON.parse(state.values.get(prefix('owner'))!), { ...change, conflict: true });
  assert.deepEqual(state.saved, []);
  assert.deepEqual(state.removed, []);
});

test('a failed request or unrelated successful receipt cannot remove the queued rating', async () => {
  for (const fetcher of [
    async () => { throw new TypeError('Network unavailable'); },
    async () => Response.json({ error: '保存できませんでした。' }, { status: 503 }),
    async () => Response.json({ attempt: { ...savedAttempt, questionId: 'Q007' } }),
  ]) {
    const state = setup();
    await assert.rejects(sendQueuedRating('owner', change, { ...state, fetcher }));
    assert.equal(state.values.get(prefix('owner')), JSON.stringify(change));
    assert.deepEqual(state.saved, []);
    assert.deepEqual(state.removed, []);
  }
});


test('fetch is called without binding the dependency container as its receiver', async () => {
  const state = setup();
  const result = await sendQueuedRating('owner', change, { ...state,
    fetcher: async function(this: unknown) {
      assert.equal(this, undefined, 'browser fetch must not receive an arbitrary object as this');
      return Response.json({ attempt: savedAttempt });
    },
  });
  assert.equal(result.status, 'saved');
  assert.deepEqual(state.removed, [prefix('owner')]);
});
