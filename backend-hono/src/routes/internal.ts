import { timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import { drainClans } from '../lib/clanDelivery.js';
import { hashSecret } from '../lib/secret.js';

const internal = new Hono();

internal.get('/clan-deliveries/drain', async (c) => {
  const secret = process.env.CRON_SECRET;
  if (!secret) return c.json({ error: 'Cron is not configured.', code: 'NOT_CONFIGURED' }, 503);
  const given = hashSecret(c.req.header('Authorization') ?? '');
  const expected = hashSecret(`Bearer ${secret}`);
  if (!timingSafeEqual(Buffer.from(given), Buffer.from(expected))) {
    return c.json({ error: 'Unauthorized.', code: 'UNAUTHORIZED' }, 401);
  }
  if (process.env.CLAN_FORWARDING_ENABLED !== 'true') {
    await drainClans(new Date());
    return c.json({ ok: true, skipped: 'disabled' });
  }
  return c.json({ ok: true, ...await drainClans(new Date()) });
});

export default internal;
