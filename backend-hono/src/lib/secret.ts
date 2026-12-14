import { createHash } from 'node:crypto';

// RuneLite gives plugins no way to cryptographically prove account identity
// to a third-party server. Instead of proving identity, the caller sends a
// per-install secret and we bind it to an accountHash on first sync (TOFU
// claim) - see routes/sync.ts. We only ever store/compare the hash, never
// the raw secret.
export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

export const RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000;
export const RATE_LIMIT_MAX_REQUESTS = 30;
const MAX_TRACKED_KEYS = 10_000;
const syncRequestTimestamps = new Map<string, number[]>();

// nowMs is injectable so tests can simulate the window passing without
// real sleeps.
export function isRateLimited(key: string, nowMs: number = Date.now(), limit = RATE_LIMIT_MAX_REQUESTS, mode: 'record' | 'check' = 'record'): boolean {
  const recent = (syncRequestTimestamps.get(key) ?? []).filter(
    (t) => nowMs - t < RATE_LIMIT_WINDOW_MS
  );
  if (mode === 'check') return recent.length >= limit;
  if (recent.length === 0) {
    syncRequestTimestamps.delete(key);
  }
  if (!syncRequestTimestamps.has(key) && syncRequestTimestamps.size >= MAX_TRACKED_KEYS) {
    for (const [trackedKey, timestamps] of syncRequestTimestamps) {
      if (nowMs - timestamps[timestamps.length - 1] >= RATE_LIMIT_WINDOW_MS) {
        syncRequestTimestamps.delete(trackedKey);
      }
    }
    while (syncRequestTimestamps.size >= MAX_TRACKED_KEYS) {
      syncRequestTimestamps.delete(syncRequestTimestamps.keys().next().value!);
    }
  }
  recent.push(nowMs);
  syncRequestTimestamps.delete(key);
  syncRequestTimestamps.set(key, recent.slice(-(limit + 1)));
  return recent.length > limit;
}

export function rateLimiterKeyCount(): number {
  return syncRequestTimestamps.size;
}

export function resetRateLimiter(): void {
  syncRequestTimestamps.clear();
}
