import assert from 'node:assert/strict';
import test from 'node:test';
import type { Attempt } from '../lib/model';
import type { PendingBatchAttempt, PendingBatch, BatchQueueState } from '../lib/attempt-batch-queue';
import { ATTEMPT_USER_HEADER } from '../lib/attempt-user-header.ts';

const { createAttemptBatchQueue, isCompleteBatchReceipt } =
  await import(new URL('../lib/attempt-batch-queue.ts', import.meta.url).href) as typeof import('../lib/attempt-batch-queue');

const batchId = 'e27a00d7-2456-4207-a1ec-5fc75fd7d911';
const items = (): PendingBatchAttempt[] => [
  { id: 'e27a00d7-2456-4207-a1ec-5fc75fd7d912', questionId: 'Q006', rating: '⚪︎', selectedAnswer: 'b', occurredAt: '2026-11-28T09:00:00.000Z', gradingMode: 'automatic' },
  { id: 'e27a00d7-2456-4207-a1ec-5fc75fd7d913', questionId: 'Q007', rating: '×', selectedAnswer: 'a', occurredAt: '2026-11-28T09:00:00.000Z', gradingMode: 'automatic' },
];
const receipts = (attempts = items()): Attempt[] => attempts.map(({ gradingMode: _mode, ...attempt }) => ({ ...attempt, savedAt: '2026-11-28T09:00:01.000Z' }));
const response = (attempts: unknown, status = 201) => Response.json({ attempts }, { status });
const settle = () => new Promise<void>(resolve => setImmediate(resolve));

class MemoryStorage {
  values = new Map<string, string>();
  writes: { key: string; value: string }[] = [];
  failWrite = false;
  get length() { return this.values.size; }
  key(index: number) { return [...this.values.keys()][index] ?? null; }
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) {
    if (this.failWrite) throw new Error('Storage full');
    this.writes.push({ key, value }); this.values.set(key, value);
  }
  removeItem(key: string) { this.values.delete(key); }
}

function setup(fetcher: typeof fetch, storage = new MemoryStorage(), userId = 'owner') {
  const saved: Attempt[][] = [];
  const states: BatchQueueState[] = [];
  const queue = createAttemptBatchQueue({ userId, storage: () => storage, fetcher,
    uuid: () => batchId, onSaved: value => saved.push(value), onChange: state => states.push(state) });
  return { queue, storage, saved, states };
}

test('the complete group is written once before any network request begins', async () => {
  const storage = new MemoryStorage();
  let requests = 0;
  const { queue, saved } = setup(async (_input, init) => {
    requests++;
    assert.equal(new Headers(init?.headers).get(ATTEMPT_USER_HEADER), 'owner');
    assert.equal(storage.writes.length, 1);
    const record = JSON.parse(storage.writes[0].value) as PendingBatch;
    assert.deepEqual(record.attempts, items());
    assert.deepEqual(JSON.parse(String(init?.body)), { attempts: record.attempts });
    return response(receipts());
  }, storage);
  assert.equal(queue.queue(items()), true);
  await settle();
  assert.equal(requests, 1);
  assert.deepEqual(saved, [receipts()]);
  assert.equal(storage.length, 0);
});

test('storage failure leaves no partial record and starts no request', async () => {
  let requests = 0;
  const { queue, storage, states } = setup(async () => { requests++; return response(receipts()); });
  storage.failWrite = true;
  assert.equal(queue.queue(items()), false);
  await settle();
  assert.equal(requests, 0);
  assert.equal(storage.length, 0);
  assert.match(states.at(-1)!.error, /一時保存できない/);
});

test('a lost response retains one group and retry uses exactly the same event payload', async () => {
  const bodies: string[] = [];
  const { queue, saved, storage } = setup(async (_input, init) => {
    bodies.push(String(init?.body));
    if (bodies.length === 1) throw new Error('Connection lost after commit');
    return response(receipts());
  });
  const answers = items();
  assert.equal(queue.queue(answers), true);
  answers[0].selectedAnswer = 'e';
  await settle();
  assert.equal(queue.readQueue().length, 1);
  assert.equal(saved.length, 0);
  await queue.retry();
  assert.equal(bodies.length, 2);
  assert.equal(bodies[0], bodies[1]);
  assert.equal(JSON.parse(bodies[1]).attempts[0].selectedAnswer, 'b');
  assert.equal(saved.length, 1);
  assert.equal(storage.length, 0);
});

test('partial, duplicate, unrelated or missing receipts cannot remove or merge the queued group', async () => {
  const invalidReceipts: unknown[] = [
    receipts().slice(0, 1), [receipts()[0], receipts()[0]],
    receipts().map((item, index) => index ? { ...item, questionId: 'Q001' } : item),
    receipts().map(item => ({ ...item, savedAt: undefined })),
    receipts().map(item => ({ ...item, selectedAnswer: 'e' })), null,
  ];
  for (const invalid of invalidReceipts) {
    const { queue, saved, storage, states } = setup(async () => response(invalid));
    assert.equal(queue.queue(items()), true);
    await settle();
    assert.equal(saved.length, 0);
    assert.equal(storage.length, 1);
    assert.match(states.at(-1)!.error, /連問全体の保存/);
  }
});

test('a current confidence correction in the complete receipt is retained', async () => {
  const corrected = receipts();
  corrected[0] = { ...corrected[0], rating: '◎', originalRating: '⚪︎', ratingRevision: 1,
    ratingChanges: [{ id: 'e27a00d7-2456-4207-a1ec-5fc75fd7d914', rating: '◎', changedAt: '2026-11-28T09:01:00.000Z' }] };
  const { queue, saved, storage } = setup(async () => response(corrected));
  queue.queue(items());
  await settle();
  assert.deepEqual(saved, [corrected]);
  assert.equal(storage.length, 0);
  assert.equal(isCompleteBatchReceipt({ id: batchId, attempts: items() }, [...corrected].reverse()), true);
});

test('concurrent retries do not send a batch already in flight a second time', async () => {
  let requests = 0;
  let finish!: (value: Response) => void;
  const waiting = new Promise<Response>(resolve => { finish = resolve; });
  const { queue, saved, states } = setup(async () => { requests++; return waiting; });
  queue.queue(items());
  await Promise.all([queue.retry(), queue.retry()]);
  assert.equal(requests, 1);
  assert.equal(states.at(-1)!.sending, true);
  finish(response(receipts()));
  await settle();
  assert.equal(saved.length, 1);
  assert.equal(states.at(-1)!.sending, false);
});

test('each user reads and acknowledges only their own stored batches', async () => {
  const storage = new MemoryStorage();
  const record = JSON.stringify({ id: batchId, attempts: items() });
  storage.setItem(`mcq-practice:batches:other:${batchId}`, record);
  storage.setItem(`mcq-practice:batches:owner:${batchId}`, record);
  let requests = 0;
  const { queue } = setup(async () => { requests++; return response(receipts()); }, storage);
  assert.equal(queue.readQueue().length, 1);
  await queue.retry();
  assert.equal(requests, 1);
  assert.equal(storage.getItem(`mcq-practice:batches:other:${batchId}`), record);
  assert.equal(storage.getItem(`mcq-practice:batches:owner:${batchId}`), null);
});

test('malformed stored records remain untouched and produce a visible error', async () => {
  const storage = new MemoryStorage();
  const key = 'mcq-practice:batches:owner:broken';
  storage.setItem(key, '{broken');
  let requests = 0;
  const { queue, states } = setup(async () => { requests++; return response(receipts()); }, storage);
  assert.deepEqual(queue.readQueue(), []);
  await queue.retry();
  assert.equal(requests, 0);
  assert.equal(storage.getItem(key), '{broken');
  assert.match(states.at(-1)!.error, /削除せず/);
});

test('incomplete groups, mismatched timestamps and duplicate event ids cannot be queued', () => {
  const invalid = [items().slice(0, 1), items().map((item, i) => i ? { ...item, questionId: 'Q001' } : item),
    items().map((item, i) => i ? { ...item, occurredAt: '2026-11-28T09:00:01.000Z' } : item),
    items().map(item => ({ ...item, id: items()[0].id })),
    items().map(item => ({ ...item, selectedAnswer: '' })),
    items().map(item => ({ ...item, gradingMode: undefined }))];
  let requests = 0;
  const { queue, storage } = setup(async () => { requests++; return response(receipts()); });
  for (const value of invalid) assert.equal(queue.queue(value), false);
  assert.equal(storage.length, 0);
  assert.equal(requests, 0);
});

test('an existing batch id is never overwritten by a new queue operation', () => {
  const storage = new MemoryStorage();
  const key = `mcq-practice:batches:owner:${batchId}`;
  storage.setItem(key, 'previous record');
  const { queue } = setup(async () => response(receipts()), storage);
  assert.equal(queue.queue(items()), false);
  assert.equal(storage.getItem(key), 'previous record');
});

test('an account-change 409 retains the original batch and sends its original user header on retry', async () => {
  let signedInUser = 'other';
  const requestedUsers: Array<string | null> = [];
  const { queue, storage, saved, states } = setup(async (_input, init) => {
    const requestedUser = new Headers(init?.headers).get(ATTEMPT_USER_HEADER);
    requestedUsers.push(requestedUser);
    return requestedUser === signedInUser ? response(receipts()) :
      Response.json({ code: 'account_changed', error: '画面を再読み込みしてください。' }, { status: 409 });
  });
  assert.equal(queue.queue(items()), true);
  const queuedValue = storage.getItem(queue.prefix + batchId);
  await settle();
  assert.equal(storage.getItem(queue.prefix + batchId), queuedValue);
  assert.equal(saved.length, 0);
  assert.equal(states.at(-1)!.error, '画面を再読み込みしてください。');
  await queue.retry();
  assert.deepEqual(requestedUsers, ['owner', 'owner']);
  assert.equal(storage.getItem(queue.prefix + batchId), queuedValue);
  signedInUser = 'owner';
  await queue.retry();
  assert.deepEqual(requestedUsers, ['owner', 'owner', 'owner']);
  assert.equal(saved.length, 1);
  assert.equal(storage.getItem(queue.prefix + batchId), null);
});
