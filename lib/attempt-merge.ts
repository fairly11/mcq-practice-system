import type { Attempt } from './model.ts';

export function compareAttempts(a: Attempt, b: Attempt): number {
  return a.occurredAt.localeCompare(b.occurredAt) ||
    (a.savedAt ?? '').localeCompare(b.savedAt ?? '') || a.id.localeCompare(b.id);
}

export function mergeAttempts(previous: Attempt[], incoming: Attempt[]): Attempt[] {
  const byId = new Map<string, Attempt>();
  for (const records of [previous, incoming]) {
    for (const record of records) {
      const existing = byId.get(record.id);
      // A delayed GET or original POST receipt must not replace a newer rating.
      // Legacy records have revision zero; equal revisions prefer the incoming
      // record, including server metadata returned after the original save.
      if (!existing || (record.ratingRevision ?? 0) >= (existing.ratingRevision ?? 0)) {
        byId.set(record.id, record);
      }
    }
  }
  return [...byId.values()].sort(compareAttempts);
}
