import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { untrackedPbKeys } from '../db/schema.js';

// Names only, one count per sync. Bounded by the request key caps, and a
// failure must never fail the sync, so it is logged without the names.
export async function recordUntrackedKeys(keys: Set<string>, now = new Date()) {
  if (keys.size === 0) return;
  try {
    await db
      .insert(untrackedPbKeys)
      .values([...keys].map((key) => ({ key, firstSeenAt: now, lastSeenAt: now })))
      .onConflictDoUpdate({
        target: untrackedPbKeys.key,
        set: { seenCount: sql`${untrackedPbKeys.seenCount} + 1`, lastSeenAt: now },
      });
  } catch (error) {
    console.warn('Failed to record untracked keys', {
      count: keys.size,
      // The driver message carries the query parameters, which are the key names.
      error: error instanceof Error ? error.name : 'unknown error',
    });
  }
}
