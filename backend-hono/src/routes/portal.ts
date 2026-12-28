import { randomBytes, timingSafeEqual } from 'node:crypto';
import { and, eq, ne, or } from 'drizzle-orm';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { db } from '../db/client.js';
import { clanRequests, clans } from '../db/schema.js';
import { rotateApiKey, rotateCode, rotateSigningSecret, setWebhook } from '../lib/clanAdmin.js';
import { clanSummaries, requestView, uniqueConflict } from '../lib/clanApi.js';
import { normalizeLegacyUrl } from '../lib/clanCode.js';
import { type Env, events, members, redeliver, removeMember, testWebhook } from '../lib/clanHandlers.js';
import {
  createSession, ownerKey, parseOwnerKey, portalConfigured, retentionMs, sessionSeconds, verifySession, womGroup,
} from '../lib/clanPortalAuth.js';
import { getChallenge, signingSecret, validateWebhookUrl } from '../lib/clanTransport.js';
import { hashSecret } from '../lib/secret.js';
import { isSharedRateLimited } from '../lib/sharedRateLimit.js';

const portal = new Hono<Env>();
const cookie = 'pb_clan_portal';
const path = '/api/portal';
const unauthorized = (c: Context<Env>) => c.json({ error: 'Unauthorized.', code: 'UNAUTHORIZED' }, 401);
const limited = (c: Context<Env>) => c.json({ error: 'Too many requests.', code: 'RATE_LIMITED' }, 429);
const missing = (c: Context<Env>) => c.json({ error: 'Clan not found.', code: 'CLAN_NOT_FOUND' }, 404);

function clientIp(c: Context<Env>) {
  return c.req.header('x-vercel-forwarded-for')?.split(',')[0].trim()
    || c.req.header('x-forwarded-for')?.split(',')[0].trim() || 'unknown';
}

portal.use('*', async (c, next) => {
  if (!portalConfigured()) return c.json({ error: 'Portal is not configured.', code: 'NOT_CONFIGURED' }, 503);
  if (['POST', 'PATCH', 'DELETE'].includes(c.req.method) && c.req.header('X-PBT-Portal') !== '1') {
    return c.json({ error: 'Missing portal header.', code: 'CSRF' }, 403);
  }
  c.set('now', new Date());
  await next();
});

portal.post('/requests', async c => {
  const { now } = c.var;
  if (await isSharedRateLimited(`portal:requests:${clientIp(c)}`, +now, 3)) return limited(c);
  const body = await c.req.json().catch(() => null);
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > 80 || /\p{Cc}/u.test(body.name)) {
    return c.json({ error: 'Invalid clan name.', code: 'INVALID_NAME' }, 400);
  }
  const group = womGroup(body?.womUrl);
  if (!group) return c.json({ error: 'Invalid group URL.', code: 'INVALID_WOM_URL' }, 400);
  const sql = db.$client;
  const [row] = await sql`SELECT nextval(pg_get_serial_sequence('clan_requests', 'id'))::int AS id`;
  const requestId = Number(row.id);
  const key = ownerKey(requestId);
  // Serialize the count and insert, including two requests racing for the last slot.
  const [, [state], inserted] = await sql.transaction(tx => [
    tx`SELECT pg_advisory_xact_lock(712016)`,
    tx`SELECT EXISTS(SELECT 1 FROM clan_requests WHERE wom_group_id = ${group} AND status <> 'rejected') AS taken`,
    tx`INSERT INTO clan_requests (id, name, wom_group_id, owner_key_hash, created_at)
       SELECT ${requestId}, ${name}, ${group}, ${hashSecret(key)}, ${now}
       WHERE (SELECT count(*) FROM clan_requests WHERE status = 'pending') < 20
       ON CONFLICT DO NOTHING RETURNING id`,
  ]);
  if (!inserted.length) {
    if (state.taken) return c.json({ error: 'Group already reserved.', code: 'WOM_GROUP_TAKEN' }, 409);
    return c.json({ error: 'Too many pending requests.', code: 'PENDING_LIMIT' }, 429);
  }
  return c.json({ requestId, status: 'pending', ownerKey: key }, 201);
});

portal.post('/login', async c => {
  const { now } = c.var;
  const bucket = `portal:login-failures:${clientIp(c)}`;
  if (await isSharedRateLimited(bucket, +now, 10, 'check')) return limited(c);
  const key = (await c.req.json().catch(() => null))?.ownerKey;
  const id = parseOwnerKey(key);
  const [row] = id ? await db.select().from(clanRequests).where(eq(clanRequests.id, id)) : [];
  if (!id || !timingSafeEqual(Buffer.from(hashSecret(key)), Buffer.from(row?.ownerKeyHash ?? '0'.repeat(64))) || !row) {
    return await isSharedRateLimited(bucket, +now, 10) ? limited(c) : unauthorized(c);
  }
  setCookie(c, cookie, createSession(id, row.sessionEpoch, now), {
    path, httpOnly: true, sameSite: 'Strict', maxAge: sessionSeconds,
    secure: Boolean(process.env.VERCEL) || process.env.NODE_ENV === 'production',
  });
  return c.json({ request: requestView(row) });
});

portal.post('/logout', c => {
  deleteCookie(c, cookie, { path });
  return c.json({ ok: true });
});

async function loadSession(id: number, epoch: number) {
  const [row] = await db.select({
    request: clanRequests,
    clan: { id: clans.id, slug: clans.slug, name: clans.name, webhookUrl: clans.webhookUrl },
  }).from(clanRequests).leftJoin(clans, and(eq(clans.id, clanRequests.clanId), ne(clans.status, 'deleted')))
    .where(and(eq(clanRequests.id, id), eq(clanRequests.sessionEpoch, epoch)));
  return row;
}

portal.get('/session', async c => {
  const session = verifySession(getCookie(c, cookie), c.var.now);
  const row = session && await loadSession(session.id, session.epoch);
  if (!row) return unauthorized(c);
  const { request, clan } = row;
  return c.json({ request: requestView(request), clan: clan && { slug: clan.slug, name: clan.name } });
});

function owner(bucket = 'shared', limit = 120): MiddlewareHandler<Env> {
  return async (c, next) => {
    const session = verifySession(getCookie(c, cookie), c.var.now);
    if (!session) return unauthorized(c);
    if (await isSharedRateLimited(`portal:clan:${session.id}:${bucket}`, +c.var.now, limit)) return limited(c);
    const row = await loadSession(session.id, session.epoch);
    if (!row) return unauthorized(c);
    if (!row.clan || row.request.status !== 'approved') return missing(c);
    if ((bucket === 'test' || bucket === 'redeliver') && process.env.CLAN_FORWARDING_ENABLED !== 'true') {
      return c.json({ error: 'Forwarding disabled.', code: 'FORWARDING_DISABLED' }, 409);
    }
    c.set('clan', row.clan);
    await next();
  };
}

async function detail(c: Context<Env>) {
  const id = c.var.clan.id;
  const [row] = await clanSummaries(id);
  if (!row || row.status === 'deleted') return missing(c);
  const { id: clanId, requestId, womGroupId, deletedAt, ...summary } = row;
  const [credentials] = await db.select({
    version: clans.signingSecretVersion, challenge: clans.legacyUrlChallengeHash,
  }).from(clans).where(eq(clans.id, id));
  return c.json({ clan: { ...summary, signingSecret: signingSecret(clanId, credentials.version),
    legacyChallengePending: !!credentials.challenge } });
}

portal.get('/clan', owner(), detail);
portal.get('/clan/members', owner('members', 20), members);
portal.delete('/clan/members/:playerId', owner(), removeMember);
portal.get('/clan/events', owner('events', 60), events);
portal.post('/clan/events/redeliver', owner('redeliver', 6), redeliver);
portal.post('/clan/test', owner('test', 6), testWebhook);

portal.patch('/clan', owner(), async c => {
  const body = await c.req.json().catch(() => null);
  if (!body || Object.keys(body).length !== 1 || body.webhookUrl === undefined) {
    return c.json({ error: 'Expected webhookUrl.', code: 'INVALID_BODY' }, 400);
  }
  const url = body.webhookUrl;
  if (url !== null && (typeof url !== 'string' || !validateWebhookUrl(url))) {
    return c.json({ error: 'Invalid webhook URL.', code: 'INVALID_WEBHOOK_URL' }, 400);
  }
  await setWebhook(c.var.clan.id, url, c.var.now);
  return detail(c);
});

portal.post('/clan/rotate-api-key', owner(), async c =>
  c.json({ apiKey: await rotateApiKey(c.var.clan.id, c.var.now) }));
portal.post('/clan/rotate-code', owner(), async c =>
  c.json({ code: await rotateCode(c.var.clan.id, c.var.now) }));
portal.post('/clan/rotate-signing-secret', owner(), async c =>
  c.json({ signingSecret: await rotateSigningSecret(c.var.clan.id, c.var.now) }));

for (const action of ['pause', 'unpause']) {
  portal.post(`/clan/${action}`, owner(), async c => {
    const pause = action === 'pause';
    const [changed] = await db.update(clans).set({
      status: pause ? 'suspended' : 'active', suspendedBy: pause ? 'owner' : null, updatedAt: c.var.now,
    }).where(and(eq(clans.id, c.var.clan.id), ne(clans.status, 'deleted'),
      or(pause ? eq(clans.status, 'active') : undefined, eq(clans.suspendedBy, 'owner'))))
      .returning({ id: clans.id });
    if (!changed) return c.json({ error: 'Cannot change suspension.', code: 'ADMIN_SUSPENDED' }, 409);
    return detail(c);
  });
}

function wellKnown(url: string) {
  return new URL(url).origin + '/.well-known/pb-tracker-clan-challenge.txt';
}

portal.post('/clan/legacy-url', owner(), async c => {
  const url = normalizeLegacyUrl((await c.req.json().catch(() => null))?.url);
  if (!url) return c.json({ error: 'Invalid legacy URL.', code: 'INVALID_LEGACY_URL' }, 400);
  const challenge = randomBytes(32).toString('base64url');
  try {
    await db.update(clans).set({ legacyUrl: url, legacyUrlVerifiedAt: null,
      legacyUrlChallengeHash: hashSecret(challenge), updatedAt: c.var.now }).where(eq(clans.id, c.var.clan.id));
  } catch (error) {
    if (!uniqueConflict(error, 'clans_legacy_url_unique')) throw error;
    return c.json({ error: 'URL already claimed.', code: 'LEGACY_URL_TAKEN' }, 409);
  }
  return c.json({ challenge, wellKnownUrl: wellKnown(url) });
});

portal.post('/clan/legacy-url/verify', owner('verify', 5), async c => {
  const { id } = c.var.clan;
  const [row] = await db.select({ url: clans.legacyUrl, hash: clans.legacyUrlChallengeHash })
    .from(clans).where(eq(clans.id, id));
  const absent = () => c.json({ error: 'No pending challenge.', code: 'NO_CHALLENGE' }, 409);
  if (!row?.url || !row.hash) return absent();
  const result = await getChallenge(wellKnown(row.url), 5000);
  if (result.error || !timingSafeEqual(Buffer.from(hashSecret(result.body!.trim())), Buffer.from(row.hash))) {
    return c.json({ error: 'Challenge not found.', code: 'CHALLENGE_NOT_FOUND', observedStatus: result.status }, 422);
  }
  const [changed] = await db.update(clans).set({
    legacyUrlVerifiedAt: c.var.now, legacyUrlChallengeHash: null, updatedAt: c.var.now,
  }).where(and(eq(clans.id, id), ne(clans.status, 'deleted'), eq(clans.legacyUrlChallengeHash, row.hash)))
    .returning({ id: clans.id });
  return changed ? c.json({ verified: true }) : absent();
});

portal.delete('/clan/legacy-url', owner(), async c => {
  await db.update(clans).set({ legacyUrl: null, legacyUrlVerifiedAt: null, legacyUrlChallengeHash: null,
    updatedAt: c.var.now }).where(eq(clans.id, c.var.clan.id));
  return c.json({ ok: true });
});

portal.delete('/clan', owner(), async c => {
  const { clan: { id, slug }, now } = c.var;
  const confirm = (await c.req.json().catch(() => null))?.confirmSlug;
  const mismatch = () => c.json({ error: 'Confirm the clan slug.', code: 'CONFIRMATION_MISMATCH' }, 400);
  if (confirm !== slug) return mismatch();
  const rows = await db.$client`
    WITH changed AS (
      UPDATE clans SET status = 'deleted', deleted_at = ${now}, suspended_by = null, updated_at = ${now}
      WHERE id = ${id} AND slug = ${slug} AND status <> 'deleted' RETURNING id
    )
    UPDATE clan_requests SET status = 'deleted' WHERE clan_id IN (SELECT id FROM changed) RETURNING id`;
  if (!rows.length) return mismatch();
  return c.json({ ok: true, purgeAfter: new Date(+now + retentionMs) });
});

portal.all('*', c => c.json({ error: 'Not found.', code: 'NOT_FOUND' }, 404));
export default portal;
