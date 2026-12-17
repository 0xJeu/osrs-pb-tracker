import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import { Hono, type Context } from 'hono';
import { db } from '../db/client.js';
import { clanRequests, clans } from '../db/schema.js';
import { requireRecoveryAdmin } from '../lib/adminAuth.js';
import { createClan, RequestNotPending } from '../lib/clanAdmin.js';
import { clanSummaries, parseId, requestView, uniqueConflict } from '../lib/clanApi.js';
import { normalizeLegacyUrl } from '../lib/clanCode.js';
import { deriveSlug, ownerKey, retentionMs, validSecret, validSlug } from '../lib/clanPortalAuth.js';
import { hashSecret } from '../lib/secret.js';
import { checkWomGroup } from '../lib/womGroupCheck.js';

const adminClans = new Hono();

adminClans.use('*', async (c, next) => {
  const denial = await requireRecoveryAdmin(c, next);
  if (denial?.status === 401) return c.json({ error: 'Unauthorized.', code: 'UNAUTHORIZED' }, 401);
  if (denial?.status === 503) {
    return c.json({ error: 'Recovery admin is not configured.', code: 'NOT_CONFIGURED' }, 503);
  }
});

adminClans.get('/', async (c) => c.json({ clans: await clanSummaries() }));

const missing = (c: Context) => c.json({ error: 'Clan not found.', code: 'CLAN_NOT_FOUND' }, 404);
const deleted = (c: Context) => c.json({ error: 'Clan deleted.', code: 'CLAN_DELETED' }, 409);
const notDeleted = (c: Context) => c.json({ error: 'Clan is not deleted.', code: 'CLAN_NOT_DELETED' }, 409);
const notPending = (c: Context) => c.json({ error: 'Request is not pending.', code: 'REQUEST_NOT_PENDING' }, 409);
const invalidSlug = (c: Context) => c.json({ error: 'Invalid slug.', code: 'INVALID_SLUG' }, 400);

function slugConflict(c: Context, error: unknown) {
  if (!uniqueConflict(error, 'clans_slug_unique')) throw error;
  return c.json({ error: 'Slug already taken.', code: 'SLUG_TAKEN' }, 409);
}

async function summary(c: Context, id: number) {
  const [clan] = await clanSummaries(id);
  return c.json({ clan });
}

function adminView(row: typeof clanRequests.$inferSelect) {
  return { ...requestView(row), clanId: row.clanId, womCheck: row.womCheck };
}

adminClans.get('/requests', async c => {
  const status = c.req.query('status') ?? 'pending';
  if (!['pending', 'all'].includes(status) ||
      Object.entries(c.req.queries()).some(([key, values]) => key !== 'status' || values.length !== 1)) {
    return c.json({ error: 'Invalid query.', code: 'INVALID_QUERY' }, 400);
  }
  const rows = await db.select().from(clanRequests)
    .where(status === 'pending' ? eq(clanRequests.status, 'pending') : undefined)
    .orderBy(clanRequests.createdAt, clanRequests.id);
  return c.json({ requests: rows.map(adminView) });
});

for (const action of ['approve', 'reject', 'reset-owner-key', 'wom-check']) {
  adminClans.post(`/requests/:id/${action}`, async c => {
    const requestId = parseId(c.req.param('id'));
    const [row] = requestId ? await db.select().from(clanRequests).where(eq(clanRequests.id, requestId)) : [];
    if (!requestId || !row) return c.json({ error: 'Request not found.', code: 'REQUEST_NOT_FOUND' }, 404);
    const now = new Date();
    const log = () => console.info('Clan admin action', { action, requestId });
    if (action === 'reset-owner-key') {
      const key = ownerKey(requestId);
      const [changed] = await db.update(clanRequests).set({
        ownerKeyHash: hashSecret(key), sessionEpoch: sql`${clanRequests.sessionEpoch} + 1`,
      }).where(and(eq(clanRequests.id, requestId), inArray(clanRequests.status, ['pending', 'approved'])))
        .returning({ id: clanRequests.id });
      if (!changed) return c.json({ error: 'Request closed.', code: 'REQUEST_CLOSED' }, 409);
      log();
      return c.json({ ownerKey: key });
    }
    if (row.status !== 'pending') return notPending(c);
    if (action === 'wom-check') {
      const query = new URL(c.req.url).searchParams;
      if (query.size && (query.size !== 1 || query.get('refresh') !== '1')) {
        return c.json({ error: 'Invalid query.', code: 'INVALID_QUERY' }, 400);
      }
      if (row.womCheck && !query.size) {
        log();
        return c.json({ request: adminView(row) });
      }
      const womCheck = await checkWomGroup(row.womGroupId);
      const [changed] = await db.update(clanRequests).set({ womCheck })
        .where(and(eq(clanRequests.id, requestId), eq(clanRequests.status, 'pending'))).returning();
      if (!changed) return notPending(c);
      log();
      return c.json({ request: adminView(changed) });
    }
    if (action === 'reject') {
      const [changed] = await db.update(clanRequests).set({ status: 'rejected', decidedAt: now })
        .where(and(eq(clanRequests.id, requestId), eq(clanRequests.status, 'pending'))).returning();
      if (!changed) return notPending(c);
      log();
      return c.json({ request: adminView(changed) });
    }
    if (!validSecret(process.env.CLAN_WEBHOOK_SIGNING_MASTER_KEY)) {
      return c.json({ error: 'Signing key unavailable.', code: 'NOT_CONFIGURED' }, 503);
    }
    const raw = await c.req.text();
    let body;
    try {
      body = raw ? JSON.parse(raw) : {};
    } catch {
      return invalidSlug(c);
    }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return invalidSlug(c);
    const slug = body.slug === undefined ? deriveSlug(row.name) : body.slug;
    if (!validSlug(slug)) return invalidSlug(c);
    try {
      const clan = await createClan(slug, row.name, undefined, undefined, now, requestId);
      log();
      return summary(c, clan.id);
    } catch (error) {
      if (error instanceof RequestNotPending) return notPending(c);
      return slugConflict(c, error);
    }
  });
}

for (const action of ['suspend', 'unsuspend', 'restore', 'purge', 'slug', 'legacy-url']) {
  const method = action === 'slug' || action === 'legacy-url' ? 'PATCH' : 'POST';
  adminClans.on(method, `/:id/${action}`, async c => {
    const clanId = parseId(c.req.param('id'));
    const [row] = clanId ? await db.select({ status: clans.status, deletedAt: clans.deletedAt })
      .from(clans).where(eq(clans.id, clanId)) : [];
    if (!row || !clanId) return missing(c);
    const now = new Date();
    const query = db.$client;
    const log = () => console.info('Clan admin action', { action, clanId });
    if (action === 'purge' || action === 'restore') {
      if (row.status !== 'deleted' || !row.deletedAt) return notDeleted(c);
      if (action === 'purge') {
        const purgeAfter = new Date(+row.deletedAt + retentionMs);
        if (+purgeAfter > +now) return c.json({ error: 'Still recoverable.', code: 'PURGE_TOO_EARLY', purgeAfter }, 409);
        // Lock the eligible clan through both deletes so restore cannot race the FK's SET NULL.
        const cutoff = new Date(+now - retentionMs);
        const [, , purged] = await query.transaction(tx => [
          tx`SELECT id FROM clans WHERE id = ${clanId} FOR UPDATE`,
          tx`DELETE FROM clan_requests WHERE clan_id IN (
            SELECT id FROM clans WHERE id = ${clanId} AND status = 'deleted' AND deleted_at <= ${cutoff}
          )`,
          tx`DELETE FROM clans WHERE id = ${clanId} AND status = 'deleted'
             AND deleted_at <= ${cutoff} RETURNING id`,
        ]);
        if (!purged.length) return notDeleted(c);
        log();
        return c.json({ purged: true });
      }
      const restored = await query`
        WITH changed AS (
          UPDATE clans SET status = 'active', deleted_at = null, suspended_by = null, updated_at = ${now}
          WHERE id = ${clanId} AND status = 'deleted' RETURNING id
        )
        UPDATE clan_requests SET status = 'approved' WHERE clan_id IN (SELECT id FROM changed) RETURNING id`;
      if (!restored.length) return notDeleted(c);
    } else {
      if (row.status === 'deleted') return deleted(c);
      const live = and(eq(clans.id, clanId), ne(clans.status, 'deleted'));
      if (action === 'legacy-url') {
        const raw = (await c.req.json().catch(() => null))?.url;
        const url = normalizeLegacyUrl(raw);
        if (raw !== null && !url) return c.json({ error: 'Invalid legacy URL.', code: 'INVALID_LEGACY_URL' }, 400);
        const [, , updated] = await query.transaction(tx => [
          tx`SELECT id FROM clans WHERE id = ${clanId} FOR UPDATE`,
          tx`UPDATE clans SET legacy_url = null, legacy_url_verified_at = null, legacy_url_challenge_hash = null,
             updated_at = ${now} WHERE legacy_url = ${url} AND id <> ${clanId}
             AND EXISTS (SELECT 1 FROM clans WHERE id = ${clanId} AND status <> 'deleted')`,
          tx`UPDATE clans SET legacy_url = ${url}, legacy_url_verified_at = ${url ? now : null},
             legacy_url_challenge_hash = null, updated_at = ${now}
             WHERE id = ${clanId} AND status <> 'deleted' RETURNING id`,
        ]);
        if (!updated.length) return deleted(c);
      } else if (action === 'slug') {
        const slug = (await c.req.json().catch(() => null))?.slug;
        if (!validSlug(slug)) return invalidSlug(c);
        try {
          const changed = await db.update(clans).set({ slug, updatedAt: now }).where(live).returning({ id: clans.id });
          if (!changed.length) return deleted(c);
        } catch (error) {
          return slugConflict(c, error);
        }
      } else {
        const suspend = action === 'suspend';
        const changed = await db.update(clans).set({ status: suspend ? 'suspended' : 'active',
          suspendedBy: suspend ? 'admin' : null, updatedAt: now }).where(live).returning({ id: clans.id });
        if (!changed.length) return deleted(c);
      }
    }
    log();
    return summary(c, clanId);
  });
}

export default adminClans;
