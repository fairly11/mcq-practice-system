import type { Attempt } from './model.ts';
import groups from '../data/linked-question-groups.json' with { type: 'json' };
import { ATTEMPT_USER_HEADER } from './attempt-user-header.ts';

export type PendingBatchAttempt = Omit<Attempt, 'savedAt'> & { gradingMode?: 'automatic' };
export type PendingBatch = { id: string; attempts: PendingBatchAttempt[] };
export type BatchQueueState = { pending: PendingBatch[]; error: string; sending: boolean };
type StorageLike = Pick<Storage, 'length' | 'key' | 'getItem' | 'setItem' | 'removeItem'>;
type Dependencies = {
  userId: string;
  storage: () => StorageLike;
  fetcher: typeof fetch;
  onSaved: (attempts: Attempt[]) => void;
  onChange?: (state: BatchQueueState) => void;
  uuid?: () => string;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const RATINGS = ['◎', '⚪︎', '△', '×'];
const malformed = '保存待ちの連問記録を読み込めません。ブラウザのデータを削除せず、この表示をお知らせください。';
class BatchReceiptError extends Error {}

function validAttempts(value: unknown): value is PendingBatchAttempt[] {
  if (!Array.isArray(value) || value.length < 2 || value.length > 3) return false;
  const items = value as PendingBatchAttempt[];
  if (!items.every(item => item && typeof item === 'object' && !Array.isArray(item) &&
    typeof item.id === 'string' && UUID.test(item.id) && typeof item.questionId === 'string' &&
    item.gradingMode === 'automatic' && ['⚪︎', '×'].includes(item.rating) &&
    typeof item.occurredAt === 'string' && Number.isFinite(Date.parse(item.occurredAt)) &&
    typeof item.selectedAnswer === 'string' && item.selectedAnswer.trim().length > 0 && item.selectedAnswer.length <= 200)) return false;
  if (new Set(items.map(item => item.id)).size !== items.length ||
    new Set(items.map(item => item.questionId)).size !== items.length ||
    new Set(items.map(item => item.occurredAt)).size !== 1) return false;
  return groups.some(group => group.questionIds.length === items.length &&
    group.questionIds.every(id => items.some(item => item.questionId === id)));
}

function validBatch(value: unknown): value is PendingBatch {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as PendingBatch;
  return typeof item.id === 'string' && UUID.test(item.id) && validAttempts(item.attempts);
}

/** A partial or unrelated receipt must never acknowledge the queued group. */
export function isCompleteBatchReceipt(batch: PendingBatch, value: unknown): value is Attempt[] {
  if (!Array.isArray(value) || value.length !== batch.attempts.length) return false;
  const received = value as Attempt[];
  if (new Set(received.map(item => item?.id)).size !== received.length) return false;
  return batch.attempts.every(expected => {
    const saved = received.find(item => item?.id === expected.id);
    return !!saved && saved.questionId === expected.questionId && RATINGS.includes(saved.rating) &&
      saved.occurredAt === expected.occurredAt && saved.selectedAnswer === expected.selectedAnswer &&
      typeof saved.savedAt === 'string' && Number.isFinite(Date.parse(saved.savedAt));
  });
}

/** Store one complete linked group, then keep its identifiers through every retry. */
export function createAttemptBatchQueue(dependencies: Dependencies) {
  const prefix = `mcq-practice:batches:${dependencies.userId}:`;
  const inFlight = new Set<string>();
  let pending: PendingBatch[] = [];
  let readError = '';
  let actionError = '';
  let active = true;
  const emit = () => {
    if (active) dependencies.onChange?.({ pending: [...pending], error: readError || actionError, sending: inFlight.size > 0 });
  };

  const readQueue = (): PendingBatch[] => {
    const records: PendingBatch[] = [];
    readError = '';
    try {
      const storage = dependencies.storage();
      for (let index = 0; index < storage.length; index++) {
        const key = storage.key(index);
        if (!key?.startsWith(prefix)) continue;
        try {
          const item: unknown = JSON.parse(storage.getItem(key) || 'null');
          if (!validBatch(item) || key !== prefix + item.id) throw new Error(malformed);
          records.push(item);
        } catch { readError = malformed; }
      }
      pending = records.sort((a, b) => a.attempts[0].occurredAt.localeCompare(b.attempts[0].occurredAt) || a.id.localeCompare(b.id));
    } catch { readError = malformed; }
    emit();
    return [...pending];
  };

  const send = async (batch: PendingBatch): Promise<void> => {
    if (!active || inFlight.has(batch.id)) return;
    inFlight.add(batch.id);
    emit();
    try {
      const response = await dependencies.fetcher('/api/attempts/batch', {
        method: 'POST', headers: { 'Content-Type': 'application/json', [ATTEMPT_USER_HEADER]: dependencies.userId },
        body: JSON.stringify({ attempts: batch.attempts }), signal: AbortSignal.timeout(20_000),
      });
      const parsed: unknown = await response.json();
      const result = parsed && typeof parsed === 'object' ? parsed as { attempts?: unknown; error?: unknown } : {};
      if (!response.ok || !isCompleteBatchReceipt(batch, result.attempts)) {
        throw new BatchReceiptError(typeof result.error === 'string' ? result.error : '連問全体の保存を確認できませんでした。同じ記録を再送してください。');
      }
      if (active) dependencies.onSaved(result.attempts);
      try {
        dependencies.storage().removeItem(prefix + batch.id);
        actionError = '';
      } catch {
        actionError = '連問は保存済みですが、このブラウザの送信待ち表示を消せませんでした。同じ記録を再送しても重複しません。';
      }
    } catch (cause) {
      actionError = cause instanceof BatchReceiptError ? cause.message :
        '連問を送信できませんでした。記録はこのブラウザに保存しており、同じ内容を再送できます。';
    } finally {
      inFlight.delete(batch.id);
      readQueue();
    }
  };

  const queue = (items: PendingBatchAttempt[]): boolean => {
    if (!active) return false;
    if (!validAttempts(items)) {
      actionError = '連問のすべての解答を確認してください。記録はまだ送信していません。';
      emit();
      return false;
    }
    let batch: PendingBatch;
    try {
      batch = { id: (dependencies.uuid ?? (() => crypto.randomUUID()))(), attempts: JSON.parse(JSON.stringify(items)) };
      if (!validBatch(batch)) throw new Error('Invalid batch identifier');
      const storage = dependencies.storage();
      if (storage.getItem(prefix + batch.id) !== null) throw new Error('Batch identifier already exists');
      // localStorage.setItem is one atomic write; no partial per-question queue.
      storage.setItem(prefix + batch.id, JSON.stringify(batch));
    } catch {
      actionError = '連問全体を一時保存できないため、送信を始めていません。ブラウザの空き容量や保存設定を確認してください。';
      emit();
      return false;
    }
    actionError = '';
    readQueue();
    void send(batch);
    return true;
  };

  const retry = async (): Promise<void> => {
    for (const item of readQueue()) await send(item);
  };

  return { prefix, readQueue, queue, retry, setActive(value: boolean) { active = value; if (active) emit(); } };
}
