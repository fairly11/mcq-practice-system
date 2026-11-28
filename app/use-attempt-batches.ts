"use client";

import { useEffect, useMemo, useRef, useState } from 'react';
import type { Attempt } from '../lib/model';
import { createAttemptBatchQueue } from '../lib/attempt-batch-queue';
import type { BatchQueueState } from '../lib/attempt-batch-queue';
export type { PendingBatch } from '../lib/attempt-batch-queue';

export function useAttemptBatches(userId: string, onSaved: (attempts: Attempt[]) => void) {
  const [state, setState] = useState<BatchQueueState>({ pending: [], error: '', sending: false });
  const savedCallback = useRef(onSaved);
  savedCallback.current = onSaved;
  const controller = useMemo(() => createAttemptBatchQueue({
    userId,
    storage: () => localStorage,
    fetcher: (...args) => fetch(...args),
    onSaved: attempts => savedCallback.current(attempts),
    onChange: setState,
  }), [userId]);

  useEffect(() => {
    controller.setActive(true);
    void controller.retry();
    const onOnline = () => { void controller.retry(); };
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key.startsWith(controller.prefix)) void controller.retry();
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('storage', onStorage);
    return () => {
      controller.setActive(false);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('storage', onStorage);
    };
  }, [controller]);

  return { ...state, queue: controller.queue, retry: controller.retry, readQueue: controller.readQueue };
}
