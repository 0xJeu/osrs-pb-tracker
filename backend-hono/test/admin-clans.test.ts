import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { app } from '../src/app.js';
import { createRecoveryAdminSession, RECOVERY_ADMIN_COOKIE } from '../src/lib/adminAuth.js';
import * as delivery from '../src/lib/clanDelivery.js';
import { createClan, syncClan } from './clanFixtures.js';

const base = '/api/admin/recovery/clans';

beforeEach(() => {
  vi.stubEnv('RECOVERY_ADMIN_PASSWORD', 'local-clan-admin-test');
  vi.spyOn(delivery, 'scheduleClanDrain').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

it('requires a session on every oversight route', async () => {
  for (const path of ['', '/1/suspend', '/1/unsuspend']) {
    const res = await app.request(base + path, { method: path ? 'POST' : 'GET' });
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ code: 'UNAUTHORIZED' });
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.has('access-control-allow-origin')).toBe(false);
  }
  vi.stubEnv('RECOVERY_ADMIN_PASSWORD', '');
  expect((await app.request(base)).status).toBe(503);
});

it('shows safe counts and suspends and restores a clan', async () => {
  const clan = await createClan('alpha', 'https://example.org/hook');
  const admin = (path = '') => app.request(base + path, {
    method: path ? 'POST' : 'GET',
    headers: { Cookie: `${RECOVERY_ADMIN_COOKIE}=${createRecoveryAdminSession()}` },
  });
  expect((await syncClan(clan.code)).status).toBe(200);
  const text = await (await admin()).text();
  expect(text).not.toMatch(/api_key_hash|apiKeyHash|whsec_|pbtk_|[a-f0-9]{64}/);
  expect(text.includes(clan.apiKey) || text.includes(clan.signingSecret)).toBe(false);
  expect(JSON.parse(text)).toMatchObject({
    clans: [{ id: clan.id, memberCount: 1, pendingEvents: 1, deadLetterEvents: 0 }],
  });
  expect((await admin('/2147483647/suspend')).status).toBe(404);
  expect(await (await admin(`/${clan.id}/suspend`)).json()).toMatchObject({ clan: { status: 'suspended' } });
  expect(await (await syncClan(clan.code, { pbs: { Vorkath: 68 } })).json())
    .toMatchObject({ clan: { status: 'clan_unavailable' } });
  expect(await (await admin(`/${clan.id}/unsuspend`)).json()).toMatchObject({ clan: { status: 'active' } });
  expect(await (await syncClan(clan.code, { pbs: { Vorkath: 67 } })).json())
    .toMatchObject({ clan: { status: 'member' } });
}, 60000);
