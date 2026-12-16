import { timingSafeEqual } from 'node:crypto';
import { Hono, type MiddlewareHandler } from 'hono';
import { clanSummaries, lookupClanKey, parseId } from '../lib/clanApi.js';
import { type Env, members, removeMember, events, redeliver, testWebhook } from '../lib/clanHandlers.js';
import { hashSecret } from '../lib/secret.js';
import { isSharedRateLimited } from '../lib/sharedRateLimit.js';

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
    if (!clan || clan.status === 'deleted' || !timingSafeEqual(Buffer.from(clan.hash), Buffer.from(hash))) return deny();
    if (clan.status === 'suspended') {
      return c.json({ error: 'Clan suspended.', code: 'CLAN_SUSPENDED' }, 403);
    }
    c.set('clan', { id, slug: clan.slug, webhookUrl: clan.webhookUrl });
    c.set('now', now);
    await next();
  };
}

api.get('/me', authenticate(), async (c) => {
  const [{ id, requestId, womGroupId, deletedAt, suspendedBy, legacyUrl, legacyUrlVerifiedAt, createdAt, ...summary }] = await clanSummaries(c.var.clan.id);
  return c.json(summary);
});

api.get('/members', authenticate(20), members);
api.delete('/members/:playerId', authenticate(), removeMember);
api.get('/events', authenticate(60), events);
api.post('/events/redeliver', authenticate(6), redeliver);
api.post('/webhook/test', authenticate(6), testWebhook);

export default api;
