import { randomUUID } from 'node:crypto';
import { and, eq, gt, sql } from 'drizzle-orm';
import type { Context } from 'hono';
import { db } from '../db/client.js';
import { clanEvents, clanMemberships, clans, players } from '../db/schema.js';
import { parseId } from './clanApi.js';
import { clanEnvelope, scheduleClanDrain } from './clanDelivery.js';

export type Env = { Variables: { clan: { id: number; slug: string; webhookUrl: string | null }; now: Date } };

function page(c: Context<Env>, events = false) {
  const { after = '0', limit = events ? '100' : '50', status = 'all' } = c.req.query();
  const allowed = events ? ['after', 'limit', 'status'] : ['after', 'limit'];
  if (Object.entries(c.req.queries()).some(([key, values]) => !allowed.includes(key) || values.length !== 1)
      || !/^\d+$/.test(after) || !Number.isSafeInteger(Number(after))
      || (!events && Number(after) > 2147483647)
      || !/^[1-9]\d*$/.test(limit) || Number(limit) > (events ? 500 : 100)
      || !['all', 'pending', 'delivered', 'dead_letter', 'stored'].includes(status)) return null;
  return { after: Number(after), limit: Number(limit), status };
}

export async function members(c: Context<Env>) {
  const query = page(c);
  if (!query) return c.json({ error: 'Invalid member query.', code: 'INVALID_QUERY' }, 400);
  const { after, limit } = query;
  const rows = await db.select({
    playerId: players.id,
    displayName: players.displayName,
    joinedAt: clanMemberships.joinedAt,
    joinedVia: clanMemberships.joinedVia,
    pbs: sql`(select coalesce(jsonb_agg(jsonb_build_object(
      'boss', boss, 'timeSeconds', time_seconds, 'recordedAt',
      to_char(updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    ) order by boss), '[]'::jsonb) from personal_bests where player_id = ${players.id})`,
  }).from(clanMemberships)
    .innerJoin(players, eq(players.id, clanMemberships.playerId))
    .where(and(eq(clanMemberships.clanId, c.var.clan.id), eq(clanMemberships.status, 'active'),
      gt(clanMemberships.playerId, after)))
    .orderBy(clanMemberships.playerId).limit(limit + 1);
  return c.json({ members: rows.slice(0, limit), nextAfter: rows.length > limit ? rows[limit - 1].playerId : null });
}

export async function removeMember(c: Context<Env>) {
  const playerId = parseId(c.req.param('playerId') ?? '');
  const [removed] = playerId ? await db.update(clanMemberships)
    .set({ status: 'removed', leftReason: 'removed_by_clan', leftAt: c.var.now })
    .where(and(eq(clanMemberships.clanId, c.var.clan.id),
      eq(clanMemberships.playerId, playerId), eq(clanMemberships.status, 'active')))
    .returning({ id: clanMemberships.id }) : [];
  if (!removed) return c.json({ error: 'Member not found.', code: 'MEMBER_NOT_FOUND' }, 404);
  return c.json({ ok: true });
}

export async function events(c: Context<Env>) {
  const query = page(c, true);
  if (!query) return c.json({ error: 'Invalid event query.', code: 'INVALID_QUERY' }, 400);
  const { after, limit, status } = query;
  const since = new Date(c.var.now.getTime() - 30 * 86400000);
  const rows = await db.select().from(clanEvents)
    .where(and(eq(clanEvents.clanId, c.var.clan.id), gt(clanEvents.seq, after),
      gt(clanEvents.occurredAt, since), status === 'all' ? undefined : eq(clanEvents.status, status)))
    .orderBy(clanEvents.seq).limit(limit + 1);
  const events = rows.slice(0, limit).map((row) => ({
    ...clanEnvelope(row, c.var.clan.slug),
    delivery: {
      status: row.status, attempts: row.attemptCount, lastAttemptAt: row.lastAttemptAt,
      lastHttpStatus: row.lastHttpStatus, lastError: row.lastError, deliveredAt: row.deliveredAt,
    },
  }));
  return c.json({ events, nextAfter: rows.length > limit ? rows[limit - 1].seq : null });
}

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
export async function redeliver(c: Context<Env>) {
  const { id, webhookUrl } = c.var.clan;
  if (!webhookUrl) return c.json({ error: 'No webhook URL.', code: 'NO_WEBHOOK_URL' }, 409);
  const body = await c.req.json().catch(() => null);
  const ids = body?.eventIds;
  if (!body || Object.keys(body).length !== 1 || (body.allDeadLetters !== true
      && (!Array.isArray(ids) || !ids.length || ids.length > 500
        || !ids.every((value) => typeof value === 'string' && uuid.test(value))))) {
    return c.json({ error: 'Invalid redelivery request.', code: 'INVALID_BODY' }, 400);
  }
  const now = c.var.now.toISOString();
  const [result] = await db.$client`
    with batch as materialized (
      select seq from clan_events where clan_id = ${id} and status = 'dead_letter'
        and (${ids ?? null}::uuid[] is null or id = any(${ids ?? null}::uuid[]))
      order by seq limit 500 for update
    ), requeued as (
      update clan_events e set status = 'pending', attempt_count = 0, next_attempt_at = ${now},
        dead_lettered_at = ${now}, locked_until = null
      from batch where e.seq = batch.seq and e.clan_id = ${id} returning e.seq
    )
    update clans set consecutive_failures = 0, retry_after = null, updated_at = ${now}
    where id = ${id} returning (select count(*)::int from requeued) as requeued`;
  scheduleClanDrain(c.var.now);
  return c.json({ requeued: result.requeued });
}

export async function testWebhook(c: Context<Env>) {
  const { id, webhookUrl } = c.var.clan;
  if (!webhookUrl) return c.json({ error: 'No webhook URL.', code: 'NO_WEBHOOK_URL' }, 409);
  const eventId = randomUUID();
  // An explicit test must not wait out the pause left by earlier failures.
  await db.update(clans).set({ consecutiveFailures: 0, retryAfter: null }).where(eq(clans.id, id));
  await db.insert(clanEvents).values({
    id: eventId, clanId: id, type: 'webhook.test', status: 'pending',
    data: { message: 'PB Tracker webhook test' }, occurredAt: c.var.now, nextAttemptAt: c.var.now,
  });
  scheduleClanDrain(c.var.now);
  return c.json({ eventId }, 202);
}
