import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { app } from '../src/app.js';
import { db } from '../src/db/client.js';
import { clanEvents, clanMemberships } from '../src/db/schema.js';
import { createClan } from './clanFixtures.js';
import { insertTestPlayerWithPb } from './helpers.js';

const drain = (token = 'test-only') => app.request('/api/internal/clan-deliveries/drain', {
  headers: { Authorization: `Bearer ${token}`, Origin: 'https://example.org' },
});

it('requires cron auth even while disabled and never enables browser access', async () => {
  vi.stubEnv('CRON_SECRET', '');
  expect((await drain()).status).toBe(503);
  vi.stubEnv('CRON_SECRET', 'test-only');
  expect((await drain('incorrect')).status).toBe(401);
  vi.stubEnv('CLAN_FORWARDING_ENABLED', 'false');
  const select = vi.spyOn(db, 'select');
  const res = await drain();
  expect(res.status).toBe(200);
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(res.headers.has('access-control-allow-origin')).toBe(false);
  expect(await res.json()).toEqual({ ok: true, skipped: 'disabled' });
  expect(select).not.toHaveBeenCalled();
  select.mockRestore();
});

it('prunes old events and departures, keeps removals and reports counts', async () => {
  vi.stubEnv('CRON_SECRET', 'test-only');
  const { id: clanId } = await createClan('alpha');
  const old = new Date(Date.now() - 91 * 86400000);
  const left = await insertTestPlayerWithPb({ boss: 'vorkath', timeSeconds: 60 });
  const removed = await insertTestPlayerWithPb({ boss: 'vorkath', timeSeconds: 65 });
  const common = { clanId, joinedAt: old, leftAt: old, joinedVia: 'clan_code' };
  await db.insert(clanMemberships).values([
    { ...common, playerId: left.id, status: 'left', leftReason: 'opted_out' },
    { ...common, playerId: removed.id, status: 'removed', leftReason: 'removed_by_clan' },
  ]);
  await db.insert(clanEvents).values([
    { clanId, id: randomUUID(), type: 'webhook.test', data: {}, occurredAt: old, status: 'stored' },
    { clanId, id: randomUUID(), type: 'webhook.test', data: {},
      occurredAt: new Date(Date.now() - 4 * 86400000), status: 'pending' },
  ]);
  const res = await drain();
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ok: true, delivered: 0, failed: 0, deadLettered: 0, expired: 1, pruned: 2 });
  expect(await db.select().from(clanMemberships)).toMatchObject([{ playerId: removed.id, status: 'removed' }]);
  expect(await db.select().from(clanEvents)).toMatchObject([{ status: 'dead_letter', lastError: 'expired' }]);
}, 30000);
