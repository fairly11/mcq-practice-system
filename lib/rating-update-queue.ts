import type { Attempt, Rating } from './model.ts';
import { ATTEMPT_USER_HEADER } from './attempt-user-header.ts';

export type PendingRating = {
  id: string;
  attemptId: string;
  rating: Rating;
  expectedRevision: number;
  questionId: string;
  conflict?: boolean;
};

type Dependencies = {
  storage: Pick<Storage, 'setItem' | 'removeItem'>;
  fetcher: typeof fetch;
  onSaved: (attempt: Attempt) => void;
};

/** Only a receipt for this account's queued change may remove that change. */
export async function sendQueuedRating(userId: string, item: PendingRating, dependencies: Dependencies): Promise<{
  status: 'saved' | 'conflict' | 'account_changed';
  message?: string;
}> {
  const fetcher = dependencies.fetcher;
  const response = await fetcher('/api/attempts', {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', [ATTEMPT_USER_HEADER]: userId },
    body: JSON.stringify({ id: item.id, attemptId: item.attemptId, rating: item.rating, expectedRevision: item.expectedRevision }),
    signal: AbortSignal.timeout(20_000),
  });
  const parsed: unknown = await response.json();
  const result = parsed && typeof parsed === 'object' ? parsed as { attempt?: Attempt; error?: string; code?: string } : {};
  if (response.status === 409 && result.code === 'account_changed') {
    // Keep the original account's event byte-for-byte. This is not a rating
    // revision conflict, so it must not offer to discard it as an obsolete edit.
    return { status: 'account_changed', message: result.error || 'ログイン中のアカウントが切り替わった可能性があります。画面を再読み込みしてください。' };
  }
  const key = `mcq-practice:rating-updates:${userId}:${item.id}`;
  if (response.status === 409) {
    dependencies.storage.setItem(key, JSON.stringify({ ...item, conflict: true }));
    return { status: 'conflict', message: '別の画面で評価が変更されています。最新の評価を確認してください。' };
  }
  if (!response.ok || result.attempt?.id !== item.attemptId || result.attempt.questionId !== item.questionId) {
    throw new Error(result.error || '評価の保存を確認できませんでした。');
  }
  dependencies.onSaved(result.attempt);
  try { dependencies.storage.removeItem(key); } catch { /* Retrying the same change ID is idempotent. */ }
  return { status: 'saved' };
}
