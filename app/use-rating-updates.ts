"use client";

import { useCallback, useEffect, useRef, useState } from 'react';
import type { Attempt, Rating } from '../lib/model';
import { sendQueuedRating } from '../lib/rating-update-queue';
import type { PendingRating } from '../lib/rating-update-queue';

/** Rating edits have their own outbox: the original practice is already saved. */
export function useRatingUpdates(userId: string, onSaved: (attempt: Attempt) => void, refresh: () => Promise<void>) {
  const prefix = `mcq-practice:rating-updates:${userId}:`;
  const [pending, setPending] = useState<PendingRating[]>([]);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const inFlight = useRef(new Set<string>());

  const readQueue = useCallback(() => {
    const items: PendingRating[] = [];
    try {
      for (let index = 0; index < localStorage.length; index++) {
        const key = localStorage.key(index);
        if (!key?.startsWith(prefix)) continue;
        const item = JSON.parse(localStorage.getItem(key) || 'null') as PendingRating | null;
        if (!item || !item.id || !item.attemptId || !['◎', '⚪︎', '△', '×'].includes(item.rating) || !Number.isInteger(item.expectedRevision)) {
          throw new Error('保存待ちの評価変更を読み込めません。ブラウザのデータを削除せず、この表示をお知らせください。');
        }
        items.push(item);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '保存待ちの評価変更を読み込めませんでした。');
    }
    setPending(items);
    return items;
  }, [prefix]);

  const send = useCallback(async (item: PendingRating) => {
    if (inFlight.current.has(item.attemptId) || item.conflict) return;
    inFlight.current.add(item.attemptId);
    setSending(true);
    try {
      const result = await sendQueuedRating(userId, item, { storage: localStorage, fetcher: fetch, onSaved });
      if (result.status !== 'saved') {
        readQueue();
        void refresh();
        setError(result.message || '評価の保存を確認できませんでした。');
        return;
      }
      setError('');
    } catch (cause) {
      setError(cause instanceof Error && cause.name !== 'TimeoutError' ? cause.message : '評価を送信できませんでした。変更はこのブラウザに保存しており、同じ内容を再送できます。');
    } finally {
      inFlight.current.delete(item.attemptId);
      setSending(inFlight.current.size > 0);
      readQueue();
    }
  }, [onSaved, readQueue, refresh, userId]);

  const retry = useCallback(async () => {
    for (const item of readQueue()) await send(item);
  }, [readQueue, send]);

  const changeRating = useCallback(async (attempt: Attempt, rating: Rating) => {
    if (attempt.rating === rating || inFlight.current.has(attempt.id) || readQueue().some(item => item.attemptId === attempt.id)) return;
    const item: PendingRating = { id: crypto.randomUUID(), attemptId: attempt.id, questionId: attempt.questionId, rating, expectedRevision: attempt.ratingRevision ?? 0 };
    try { localStorage.setItem(prefix + item.id, JSON.stringify(item)); }
    catch { setError('評価変更を一時保存できないため、送信していません。ブラウザの保存設定を確認してください。'); return; }
    readQueue();
    await send(item);
  }, [prefix, readQueue, send]);

  const useLatest = useCallback(async (id: string) => {
    try { localStorage.removeItem(prefix + id); }
    catch { setError('保存待ちの変更を取り消せませんでした。'); return; }
    setError(''); readQueue(); await refresh();
  }, [prefix, readQueue, refresh]);

  useEffect(() => {
    void retry();
    const onStorage = (event: StorageEvent) => { if (event.key?.startsWith(prefix)) { readQueue(); void refresh(); } };
    const onOnline = () => { void retry(); };
    window.addEventListener('storage', onStorage);
    window.addEventListener('online', onOnline);
    return () => { window.removeEventListener('storage', onStorage); window.removeEventListener('online', onOnline); };
  }, [prefix, readQueue, refresh, retry]);

  return { pending, error, sending, changeRating, retry, useLatest, readQueue };
}
