import { sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { pbRejections } from '../db/schema.js';
import { isTrackedBoss } from './trackedBosses.js';

// Reasons the plugin may report for a PB it refused to send. Anything else is
// dropped so the admin view only ever shows codes we know how to read.
// tfa_rounded: a TFA Personal time shown without fractional precision (whole seconds).
// tfa_layout: the TFA scoreboard was open but unreadable; timeSeconds holds the
// visible cell count, which tells unseen layouts apart (plugin shortcut).
export const PLUGIN_SKIP_REASONS = new Set(['below_floor', 'phase_leak', 'delve_leak', 'tfa_rounded', 'tfa_layout']);
export const MAX_SKIPPED_ENTRIES = 25;

export type PbRejection = { boss: string; timeSeconds: number; reason: string; source: 'backend' | 'plugin' };

/** Validates the plugin's optional `skipped` list; invalid or untracked entries are ignored. */
export function parsePluginSkipped(value: unknown): PbRejection[] {
  if (!Array.isArray(value)) return [];
  const rejections: PbRejection[] = [];
  for (const item of value.slice(0, MAX_SKIPPED_ENTRIES)) {
    if (!item || typeof item !== 'object') continue;
    const { boss, seconds, reason } = item as Record<string, unknown>;
    if (typeof boss !== 'string' || boss.length > 128 || boss.includes('\u0000')) continue;
    if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0 || seconds > 86_400) continue;
    if (typeof reason !== 'string' || !PLUGIN_SKIP_REASONS.has(reason)) continue;
    const normalized = boss.trim().toLowerCase();
    if (!isTrackedBoss(normalized)) continue;
    rejections.push({ boss: normalized, timeSeconds: seconds, reason, source: 'plugin' });
  }
  return rejections;
}

/**
 * Records rejected PBs for an authorized player. Diagnostics must never break
 * a sync, so failures are logged and swallowed.
 */
export async function recordPbRejections(playerId: number, rejections: PbRejection[], now = new Date()) {
  // One INSERT cannot hit the same conflict row twice.
  const unique = [...new Map(rejections.map((r) => [JSON.stringify([r.boss, Math.fround(r.timeSeconds), r.reason, r.source]), r])).values()];
  if (unique.length === 0) return;
  try {
    await db
      .insert(pbRejections)
      .values(unique.map((r) => ({
        playerId,
        boss: r.boss,
        timeSeconds: r.timeSeconds,
        reason: r.reason,
        source: r.source,
        firstSeenAt: now,
        lastSeenAt: now,
      })))
      .onConflictDoUpdate({
        target: [pbRejections.playerId, pbRejections.boss, pbRejections.timeSeconds, pbRejections.reason, pbRejections.source],
        set: { seenCount: sql`${pbRejections.seenCount} + 1`, lastSeenAt: now },
      });
  } catch (error) {
    console.warn('Failed to record PB rejections', { playerId, count: unique.length, error });
  }
}
