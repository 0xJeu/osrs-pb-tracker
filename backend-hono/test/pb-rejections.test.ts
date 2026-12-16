import { beforeEach, describe, expect, it } from 'vitest';
import { asc } from 'drizzle-orm';
import { app } from '../src/app.js';
import { db } from '../src/db/client.js';
import { pbRejections, personalBests } from '../src/db/schema.js';
import { resetRecoveryAdminLoginLimiter } from '../src/lib/adminAuth.js';
import { resetRateLimiter } from '../src/lib/secret.js';
import { resetSyncReplayCache } from '../src/lib/syncReplay.js';
import { truncateAll } from './helpers.js';

const adminPassword = 'recovery-admin-test-password-0001';
const installSecret = 'r'.repeat(20);

function sync(pbs: Record<string, number>, skipped?: unknown) {
  return app.request('/api/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ accountHash: 'rejections-account', displayName: 'Spidermon', installSecret, pbs, skipped }),
  });
}

async function rejectionRows() {
  return db
    .select({
      boss: pbRejections.boss,
      timeSeconds: pbRejections.timeSeconds,
      reason: pbRejections.reason,
      source: pbRejections.source,
      seenCount: pbRejections.seenCount,
    })
    .from(pbRejections)
    .orderBy(asc(pbRejections.boss), asc(pbRejections.source));
}

describe('PB rejection diagnostics', () => {
  beforeEach(async () => {
    process.env.RECOVERY_ADMIN_PASSWORD = adminPassword;
    await resetSyncReplayCache();
    await truncateAll();
    resetRateLimiter();
    await resetRecoveryAdminLoginLimiter();
  });

  it('records a backend floor rejection and still stores the valid PBs', async () => {
    const res = await sync({ Yama: 28.8, Zulrah: 80 });
    expect(res.status).toBe(200);

    expect(await db.select({ boss: personalBests.boss }).from(personalBests)).toEqual([{ boss: 'zulrah' }]);
    expect(await rejectionRows()).toEqual([
      { boss: 'yama', timeSeconds: 28.8, reason: 'below_floor', source: 'backend', seenCount: 1 },
    ]);
  });

  it('records the plugin skipped list, ignoring unknown reasons and untracked bosses', async () => {
    const res = await sync({ Zulrah: 80 }, [
      { boss: "Phosani's Nightmare", seconds: 47.4, reason: 'phase_leak' },
      { boss: 'Yama', seconds: 28.8, reason: 'below_floor' },
      { boss: 'Yama', seconds: 28.8, reason: 'made_up' },
      { boss: 'Cerberus', seconds: 10, reason: 'phase_leak' },
      { boss: 'Yama', seconds: 'fast', reason: 'phase_leak' },
    ]);
    expect(res.status).toBe(200);

    expect(await rejectionRows()).toEqual([
      { boss: "phosani's nightmare", timeSeconds: 47.4, reason: 'phase_leak', source: 'plugin', seenCount: 1 },
      { boss: 'yama', timeSeconds: 28.8, reason: 'below_floor', source: 'plugin', seenCount: 1 },
    ]);
  });

  it('records TFA scoreboard read diagnostics from the plugin', async () => {
    expect((await sync({ Zulrah: 80 })).status).toBe(200);
    const res = await sync({}, [
      { boss: 'Fractured Archive - Ocellus - Fastest Overall (3 players)', seconds: 412, reason: 'tfa_rounded' },
      { boss: 'fractured archive', seconds: 37, reason: 'tfa_layout' },
      { boss: 'Fractured Archive - Ocellus - Fastest Overall (3 player)', seconds: 412, reason: 'tfa_rounded' },
    ]);
    expect(res.status).toBe(200);

    expect(await rejectionRows()).toEqual([
      { boss: 'fractured archive', timeSeconds: 37, reason: 'tfa_layout', source: 'plugin', seenCount: 1 },
      { boss: 'fractured archive - ocellus - fastest overall (3 players)', timeSeconds: 412, reason: 'tfa_rounded', source: 'plugin', seenCount: 1 },
    ]);
  });

  it('accepts a skipped-only sync from a known player and counts repeats instead of adding rows', async () => {
    expect((await sync({ Zulrah: 80 })).status).toBe(200);
    const skipped = [{ boss: 'Yama', seconds: 28.8, reason: 'phase_leak' }];
    expect((await sync({}, skipped)).status).toBe(200);
    // A later, different sync reporting the same skip bumps the count.
    expect((await sync({ Zulrah: 79 }, skipped)).status).toBe(200);

    expect(await rejectionRows()).toEqual([
      { boss: 'yama', timeSeconds: 28.8, reason: 'phase_leak', source: 'plugin', seenCount: 2 },
    ]);
  });

  it('ignores a skipped-only sync from an unauthorized install', async () => {
    expect((await sync({ Zulrah: 80 })).status).toBe(200);
    const res = await app.request('/api/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accountHash: 'rejections-account',
        displayName: 'Spidermon',
        installSecret: 'x'.repeat(20),
        pbs: {},
        skipped: [{ boss: 'Yama', seconds: 28.8, reason: 'phase_leak' }],
      }),
    });
    expect(res.status).toBe(200);
    expect((await res.json()).playerId).toBeNull();
    expect(await rejectionRows()).toEqual([]);
  });

  it('serves a 30-day summary to signed-in admins only', async () => {
    expect((await sync({ Yama: 28.8, Zulrah: 80 })).status).toBe(200);

    expect((await app.request('/api/admin/recovery/rejections')).status).toBe(401);

    const loginResponse = await app.request('/api/admin/recovery/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-forwarded-for': '127.0.0.1' },
      body: JSON.stringify({ username: 'admin', password: adminPassword }),
    });
    const cookie = loginResponse.headers.get('set-cookie')?.split(';')[0] ?? '';
    const res = await app.request('/api/admin/recovery/rejections', { headers: { Cookie: cookie } });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.summary).toMatchObject([
      { boss: 'yama', reason: 'below_floor', source: 'backend', players: 1, occurrences: 1 },
    ]);
    expect(body.summary[0].fastestSeconds).toBeCloseTo(28.8, 4);
    expect(body.recent).toMatchObject([{ displayName: 'Spidermon', boss: 'yama', reason: 'below_floor' }]);
  });
});
