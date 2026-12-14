import { eq } from 'drizzle-orm';
import { Hono } from 'hono';
import { db } from '../db/client.js';
import { clans } from '../db/schema.js';
import { requireRecoveryAdmin } from '../lib/adminAuth.js';
import { clanSummaries, parseId } from '../lib/clanApi.js';

const adminClans = new Hono();

adminClans.use('*', async (c, next) => {
  const denial = await requireRecoveryAdmin(c, next);
  if (denial?.status === 401) return c.json({ error: 'Unauthorized.', code: 'UNAUTHORIZED' }, 401);
  if (denial?.status === 503) {
    return c.json({ error: 'Recovery admin is not configured.', code: 'NOT_CONFIGURED' }, 503);
  }
});

adminClans.get('/', async (c) => c.json({ clans: await clanSummaries() }));

for (const action of ['suspend', 'unsuspend'] as const) {
  adminClans.post(`/:id/${action}`, async (c) => {
    const clanId = parseId(c.req.param('id'));
    const [updated] = clanId ? await db.update(clans)
      .set({ status: action === 'suspend' ? 'suspended' : 'active', updatedAt: new Date() })
      .where(eq(clans.id, clanId)).returning({ id: clans.id }) : [];
    if (!updated) return c.json({ error: 'Clan not found.', code: 'CLAN_NOT_FOUND' }, 404);
    console.info('Clan admin action', { action, clanId });
    const [clan] = await clanSummaries(updated.id);
    return c.json({ clan });
  });
}

export default adminClans;
