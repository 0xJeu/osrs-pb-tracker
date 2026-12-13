import { randomUUID, timingSafeEqual } from 'node:crypto';
import { and, eq, gt, sql } from 'drizzle-orm';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { db } from '../db/client.js';
import { clanEvents, clanMemberships, players } from '../db/schema.js';
import { clanSummaries, lookupClanKey, parseId } from '../lib/clanApi.js';
import { clanEnvelope, scheduleClanDrain } from '../lib/clanDelivery.js';
import { hashSecret } from '../lib/secret.js';
import { isSharedRateLimited } from '../lib/sharedRateLimit.js';

type Env = { Variables: { clan: { id: number; slug: string; webhookUrl: string | null }; now: Date } };
const api = new Hono<Env>();

function authenticate(endpointLimit?: number): MiddlewareHandler<Env> {
  return async (c, next) => {
    if (process.env.CLAN_FORWARDING_ENABLED !== 'true') {
      return c.json({ error: 'Clan sharing is disabled.', code: 'DISABLED' }, 503);
    }
    const now = new Date();
    const ip = c.req.header('x-vercel-forwarded-for')?.split(',')[0].trim()
      || c.req.header('x-forwarded-for')?.split(',')[0].trim() || 'unknown';
    const failureKey = `clan:failures:${ip}`;
    const limited = () => c.json({ error: 'Too many requests.', code: 'RATE_LIMITED' }, 429);
    const deny = async () => await isSharedRateLimited(failureKey, now.getTime(), 30)
      ? limited() : c.json({ error: 'Unauthorized.', code: 'UNAUTHORIZED' }, 401);

    const match = /^Bearer (pbtk_(\d+)_[A-Za-z0-9_-]{43})$/.exec(c.req.header('Authorization') ?? '');
    const id = match && parseId(match[2]);
    if (!match || !id) return deny();

    const hash = hashSecret(match[1]);
    const key = `clan:key:${hash}`;
    if (await isSharedRateLimited(failureKey, now.getTime(), 30, 'check')
        || await isSharedRateLimited(key, now.getTime(), 300)
        || (endpointLimit && await isSharedRateLimited(`${key}:${c.req.routePath}`, now.getTime(), endpointLimit))) {
      return limited();
    }

    const clan = await lookupClanKey(id);
    if (!clan || !timingSafeEqual(Buffer.from(clan.hash), Buffer.from(hash))) return deny();
    if (clan.status === 'suspended') {
      return c.json({ error: 'Clan suspended.', code: 'CLAN_SUSPENDED' }, 403);
    }
    c.set('clan', { id, slug: clan.slug, webhookUrl: clan.webhookUrl });
    c.set('now', now);
    await next();
  };
}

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

api.get('/me', authenticate(), async (c) => {
  const [{ id, legacyUrl, legacyUrlVerifiedAt, createdAt, ...summary }] = await clanSummaries(c.var.clan.id);
  return c.json(summary);
});

api.get('/members', authenticate(20), async (c) => {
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
});

api.delete('/members/:playerId', authenticate(), async (c) => {
  const playerId = parseId(c.req.param('playerId'));
  const [removed] = playerId ? await db.update(clanMemberships)
    .set({ status: 'removed', leftReason: 'removed_by_clan', leftAt: c.var.now })
    .where(and(eq(clanMemberships.clanId, c.var.clan.id),
      eq(clanMemberships.playerId, playerId), eq(clanMemberships.status, 'active')))
    .returning({ id: clanMemberships.id }) : [];
  if (!removed) return c.json({ error: 'Member not found.', code: 'MEMBER_NOT_FOUND' }, 404);
  return c.json({ ok: true });
});

api.get('/events', authenticate(60), async (c) => {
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
});

const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
api.post('/events/redeliver', authenticate(6), async (c) => {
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
        dead_lettered_at = null, locked_until = null
      from batch where e.seq = batch.seq and e.clan_id = ${id} returning e.seq
    )
    update clans set consecutive_failures = 0, retry_after = null, updated_at = ${now}
    where id = ${id} returning (select count(*)::int from requeued) as requeued`;
  scheduleClanDrain(c.var.now);
  return c.json({ requeued: result.requeued });
});

api.post('/webhook/test', authenticate(6), async (c) => {
  const { id, webhookUrl } = c.var.clan;
  if (!webhookUrl) return c.json({ error: 'No webhook URL.', code: 'NO_WEBHOOK_URL' }, 409);
  const eventId = randomUUID();
  await db.insert(clanEvents).values({
    id: eventId, clanId: id, type: 'webhook.test', status: 'pending',
    data: { message: 'PB Tracker webhook test' }, occurredAt: c.var.now, nextAttemptAt: c.var.now,
  });
  scheduleClanDrain(c.var.now);
  return c.json({ eventId }, 202);
});

export default api;
