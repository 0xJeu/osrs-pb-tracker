import { and, eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { clanCodes, clans } from '../db/schema.js';
import { displayCode } from './clanCode.js';

export function parseId(raw: string) {
  return /^[1-9]\d{0,9}$/.test(raw) && Number(raw) <= 2147483647 ? Number(raw) : null;
}

export async function lookupClanKey(id: number) {
  const [row] = await db.select({
    id: clans.id,
    slug: clans.slug,
    status: clans.status,
    webhookUrl: clans.webhookUrl,
    hash: clans.apiKeyHash,
  }).from(clans).where(eq(clans.id, id));
  return row;
}

// Explicit projection keeps credential material out of both API responses.
export async function clanSummaries(id?: number) {
  const rows = await db.select({
    id: clans.id,
    slug: clans.slug,
    name: clans.name,
    status: clans.status,
    webhookUrl: clans.webhookUrl,
    legacyUrl: clans.legacyUrl,
    legacyUrlVerifiedAt: clans.legacyUrlVerifiedAt,
    code: clanCodes.code,
    consecutiveFailures: clans.consecutiveFailures,
    retryAfter: clans.retryAfter,
    lastSuccessAt: clans.lastSuccessAt,
    lastFailureAt: clans.lastFailureAt,
    memberCount: sql<number>`(select count(*)::int from clan_memberships
      where clan_id = ${clans.id} and status = 'active')`,
    pendingEvents: sql<number>`(select count(*)::int from clan_events
      where clan_id = ${clans.id} and status in ('pending','in_flight'))`,
    deadLetterEvents: sql<number>`(select count(*)::int from clan_events
      where clan_id = ${clans.id} and status = 'dead_letter')`,
    createdAt: clans.createdAt,
  }).from(clans)
    .innerJoin(clanCodes, and(eq(clanCodes.clanId, clans.id), eq(clanCodes.status, 'active')))
    .where(id === undefined ? undefined : eq(clans.id, id))
    .orderBy(clans.id);
  return rows.map((row) => ({ ...row, code: displayCode(row.code) }));
}
