import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { asc, eq } from 'drizzle-orm';
import { app } from '../src/app.js';
import { db } from '../src/db/client.js';
import { personalBests, players, syncAttempts } from '../src/db/schema.js';
import {
  bossCacheTag,
  cacheTags,
  playerIdCacheTag,
  profileBossBucketCacheTag,
  profileBossExactCacheTag,
} from '../src/lib/cache.js';
import { isRateLimited, rateLimiterKeyCount, resetRateLimiter } from '../src/lib/secret.js';
import { resetSyncReplayCache } from '../src/lib/syncReplay.js';
import { pruneExpiredSyncAttempts, upsertPbs } from '../src/routes/sync.js';
import { truncateAll } from './helpers.js';

const mocks = vi.hoisted(() => ({
  invalidateByTag: vi.fn(),
}));

vi.mock('@vercel/functions', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@vercel/functions')>();
  return {
    ...actual,
    invalidateByTag: mocks.invalidateByTag,
  };
});

function syncRequest(body: unknown, headers: Record<string, string> = {}) {
  return app.request('/api/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

describe('POST /api/sync', () => {
  it('rejects a missing accountHash', async () => {
    const res = await syncRequest({ displayName: 'Blitzen', installSecret: 'a'.repeat(20), pbs: {} });
    expect(res.status).toBe(400);
  });

  it('rejects a missing installSecret', async () => {
    const res = await syncRequest({ accountHash: '1', displayName: 'Blitzen', pbs: {} });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toMatch(/installSecret/);
  });

  it('rejects an installSecret shorter than 16 characters', async () => {
    const res = await syncRequest({
      accountHash: '1',
      displayName: 'Blitzen',
      installSecret: 'short',
      pbs: {},
    });
    expect(res.status).toBe(400);
  });

  it('creates a new player on first sync', async () => {
    const res = await syncRequest({
      accountHash: 'acct-1',
      displayName: 'Blitzen',
      installSecret: 'a'.repeat(20),
      pbs: { Zulrah: 80 },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('cdn-cache-control')).toBeNull();
    expect(res.headers.get('vercel-cdn-cache-control')).toBeNull();
    const json = await res.json();
    expect(json).toMatchObject({ ok: true, received: 1, updated: 1 });

    const lookup = await app.request('/api/players/blitzen');
    expect((await lookup.json()).pbs).toEqual([
      { boss: 'zulrah', timeSeconds: 80, updatedAt: expect.any(String), rank: 1 },
    ]);

    const [attempt] = await db.select().from(syncAttempts);
    expect(attempt).toMatchObject({
      playerId: json.playerId,
      outcome: 'accepted',
      httpStatus: 200,
      receivedCount: 1,
      eligibleCount: 1,
      updatedCount: 1,
    });
    expect(json.syncAttemptId).toBe(attempt.id);
  });

  it('strips in-game icon tags and non-breaking spaces from the display name', async () => {
    const res = await syncRequest({
      accountHash: 'tagged-acct',
      displayName: '<img=103><img=91>Luq\u00a0Pvm',
      installSecret: 'a'.repeat(20),
      pbs: { Zulrah: 80 },
    });
    expect(res.status).toBe(200);
    const lookup = await app.request('/api/players/Luq%20Pvm');
    expect(lookup.status).toBe(200);
    expect((await lookup.json()).displayName).toBe('Luq Pvm');
  });

  it('rejects a display name that is only tags', async () => {
    const res = await syncRequest({ accountHash: '1', displayName: '<img=1>', installSecret: 'a'.repeat(20), pbs: {} });
    expect(res.status).toBe(400);
  });

  it('keeps an old display name searchable after an authorized name change', async () => {
    const secret = 'a'.repeat(20);
    await syncRequest({ accountHash: 'rename-acct', displayName: 'Old Name', installSecret: secret, pbs: { Zulrah: 80 } });
    await syncRequest({ accountHash: 'rename-acct', displayName: 'New Name', installSecret: secret, pbs: { Zulrah: 79 } });

    const oldLookup = await app.request('/api/players/Old%20Name');
    expect(oldLookup.status).toBe(200);
    expect((await oldLookup.json()).displayName).toBe('New Name');

    const search = await app.request('/api/search/all?q=old');
    expect(await search.json()).toContainEqual({ type: 'player', value: 'New Name' });
  });

  it('silently drops bosses with no official Jagex personal best', async () => {
    const res = await syncRequest({
      accountHash: 'acct-1',
      displayName: 'Blitzen',
      installSecret: 'a'.repeat(20),
      pbs: { 'Dagannoth Prime': 60, Zulrah: 80 },
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({ ok: true, received: 2, updated: 1 });

    const lookup = await app.request('/api/players/blitzen');
    expect((await lookup.json()).pbs).toEqual([
      { boss: 'zulrah', timeSeconds: 80, updatedAt: expect.any(String), rank: 1 },
    ]);
  });

  it('silently drops physically impossible activity times', async () => {
    const res = await syncRequest({
      accountHash: 'acct-1',
      displayName: 'Blitzen',
      installSecret: 'a'.repeat(20),
      pbs: { Inferno: 12, Zulrah: 80 },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, received: 2, updated: 1 });

    const lookup = await app.request('/api/players/blitzen');
    expect((await lookup.json()).pbs).toEqual([
      { boss: 'zulrah', timeSeconds: 80, updatedAt: expect.any(String), rank: 1 },
    ]);
  });

  it('accepts timed Doom delves while rejecting the impossible bare Theatre of Blood record', async () => {
    const res = await syncRequest({
      accountHash: 'doom-acct',
      displayName: 'Delver',
      installSecret: 'a'.repeat(20),
      pbs: {
        'Doom of Mokhaiotl - Delve 1': 120.5,
        'Doom of Mokhaiotl - Delve 8': 240,
        'Doom of Mokhaiotl - Delve 8+': 300,
        'Theatre of Blood': 45,
        'Theatre of Blood - Fastest Room (3 player)': 73,
      },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, received: 5, updated: 4 });

    const lookup = await app.request('/api/players/delver');
    expect((await lookup.json()).pbs).toEqual([
      { boss: 'doom of mokhaiotl - delve 1', timeSeconds: 120.5, updatedAt: expect.any(String), rank: 1 },
      { boss: 'doom of mokhaiotl - delve 8', timeSeconds: 240, updatedAt: expect.any(String), rank: 1 },
      { boss: 'doom of mokhaiotl - delve 8+', timeSeconds: 300, updatedAt: expect.any(String), rank: 1 },
      { boss: 'theatre of blood - fastest room (3 player)', timeSeconds: 73, updatedAt: expect.any(String), rank: 1 },
    ]);
  });

  it('silently drops bare "mode" keys that duplicate an Adventure Log-labeled variant', async () => {
    const res = await syncRequest({
      accountHash: 'acct-1',
      displayName: 'Blitzen',
      installSecret: 'a'.repeat(20),
      pbs: {
        'Theatre of Blood Hard Mode': 927,
        'Theatre of Blood Entry Mode': 956,
        'Chambers of Xeric Challenge Mode': 1462,
        'Tombs of Amascut Expert Mode': 923,
        'Tombs of Amascut Entry Mode': 800,
        Zulrah: 80,
      },
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({ ok: true, received: 6, updated: 1 });

    const lookup = await app.request('/api/players/blitzen');
    expect((await lookup.json()).pbs).toEqual([
      { boss: 'zulrah', timeSeconds: 80, updatedAt: expect.any(String), rank: 1 },
    ]);
  });

  it('silently drops bare "nightmare <team size>" keys that duplicate an Adventure Log-labeled variant', async () => {
    const res = await syncRequest({
      accountHash: 'acct-1',
      displayName: 'Blitzen',
      installSecret: 'a'.repeat(20),
      pbs: {
        'Nightmare 6+ Players': 238,
        'Nightmare Solo': 900,
        'Nightmare 3 Players': 400,
        Zulrah: 80,
      },
    });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toMatchObject({ ok: true, received: 4, updated: 1 });

    const lookup = await app.request('/api/players/blitzen');
    expect((await lookup.json()).pbs).toEqual([
      { boss: 'zulrah', timeSeconds: 80, updatedAt: expect.any(String), rank: 1 },
    ]);
  });

  it('only overwrites a PB when the new time is faster', async () => {
    const secret = 'a'.repeat(20);
    await syncRequest({ accountHash: 'acct-1', displayName: 'Blitzen', installSecret: secret, pbs: { Zulrah: 80 } });
    const worse = await syncRequest({
      accountHash: 'acct-1',
      displayName: 'Blitzen',
      installSecret: secret,
      pbs: { Zulrah: 90 },
    });
    expect((await worse.json()).updated).toBe(0);

    const better = await syncRequest({
      accountHash: 'acct-1',
      displayName: 'Blitzen',
      installSecret: secret,
      pbs: { Zulrah: 75 },
    });
    expect((await better.json()).updated).toBe(1);
  });

  it('upserts a bulk PB payload as one set and only reports changed rows', async () => {
    const secret = 'a'.repeat(20);
    const initialPbs = {
      Zulrah: 80,
      Vorkath: 70,
      Araxxor: 90,
      'Phantom Muspah': 110,
      'Corrupted Gauntlet': 420,
    };

    const initial = await syncRequest({
      accountHash: 'bulk-account',
      displayName: 'Bulk Sync',
      installSecret: secret,
      pbs: initialPbs,
    });
    expect(initial.status).toBe(200);
    expect((await initial.json()).updated).toBe(5);

    const unchanged = await syncRequest({
      accountHash: 'bulk-account',
      displayName: 'Bulk Sync',
      installSecret: secret,
      pbs: initialPbs,
    });
    expect(unchanged.status).toBe(200);
    expect((await unchanged.json()).updated).toBe(0);

    const partiallyFaster = await syncRequest({
      accountHash: 'bulk-account',
      displayName: 'Bulk Sync',
      installSecret: secret,
      pbs: { ...initialPbs, Zulrah: 75, Vorkath: 75 },
    });
    expect(partiallyFaster.status).toBe(200);
    expect((await partiallyFaster.json()).updated).toBe(1);
  });

  it('short-circuits an identical successful payload before any database query or write', async () => {
    const body = {
      accountHash: 'replay-account',
      displayName: 'Replay Test',
      installSecret: 'a'.repeat(20),
      pbs: { Zulrah: 80, Vorkath: 70 },
    };
    const initial = await syncRequest(body);
    const initialJson = await initial.json();
    expect(initialJson).toMatchObject({ ok: true, updated: 2 });

    const selectSpy = vi.spyOn(db, 'select');
    const insertSpy = vi.spyOn(db, 'insert');
    const replay = await syncRequest({
      ...body,
      // Object order must not affect replay detection.
      pbs: { Vorkath: 70, Zulrah: 80 },
    });
    const replayJson = await replay.json();

    expect(replay.status).toBe(200);
    expect(replayJson).toMatchObject({
      ok: true,
      playerId: initialJson.playerId,
      received: 2,
      updated: 0,
      syncAttemptId: null,
      deduplicated: true,
    });
    expect(selectSpy).not.toHaveBeenCalled();
    expect(insertSpy).not.toHaveBeenCalled();
    selectSpy.mockRestore();
    insertSpy.mockRestore();

    const attempts = await db.select().from(syncAttempts);
    expect(attempts).toHaveLength(1);
  });

  it('does not audit an accepted no-op that reaches the database', async () => {
    const secret = 'a'.repeat(20);
    await syncRequest({
      accountHash: 'no-op-account',
      displayName: 'No-op Test',
      installSecret: secret,
      pbs: { Zulrah: 80 },
    });

    const noOp = await syncRequest({
      accountHash: 'no-op-account',
      displayName: 'No-op Test',
      installSecret: secret,
      pbs: { Zulrah: 90 },
    });

    expect(noOp.status).toBe(200);
    expect(await noOp.json()).toMatchObject({ updated: 0, syncAttemptId: null });
    const attempts = await db.select().from(syncAttempts);
    expect(attempts).toHaveLength(1);
  });

  it('deduplicates raw keys that normalize to the same boss and keeps the fastest time', async () => {
    const res = await syncRequest({
      accountHash: 'duplicate-account',
      displayName: 'Duplicate Sync',
      installSecret: 'a'.repeat(20),
      pbs: { Zulrah: 80, ' zulrah ': 75, ZULRAH: 85 },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ received: 3, updated: 1 });

    const lookup = await app.request('/api/players/duplicate%20sync');
    expect((await lookup.json()).pbs).toEqual([
      { boss: 'zulrah', timeSeconds: 75, updatedAt: expect.any(String), rank: 1 },
    ]);
  });

  it('does not move the "Recorded" timestamp on an equal or slower resync, only on a faster one', async () => {
    const secret = 'a'.repeat(20);
    await syncRequest({ accountHash: 'acct-1', displayName: 'Blitzen', installSecret: secret, pbs: { Zulrah: 80 } });
    const firstLookup = await app.request('/api/players/blitzen');
    const firstUpdatedAt = (await firstLookup.json()).pbs[0].updatedAt;

    await syncRequest({ accountHash: 'acct-1', displayName: 'Blitzen', installSecret: secret, pbs: { Zulrah: 90 } });
    const afterWorseLookup = await app.request('/api/players/blitzen');
    expect((await afterWorseLookup.json()).pbs[0].updatedAt).toBe(firstUpdatedAt);

    await syncRequest({ accountHash: 'acct-1', displayName: 'Blitzen', installSecret: secret, pbs: { Zulrah: 80 } });
    const afterEqualLookup = await app.request('/api/players/blitzen');
    expect((await afterEqualLookup.json()).pbs[0].updatedAt).toBe(firstUpdatedAt);

    await syncRequest({ accountHash: 'acct-1', displayName: 'Blitzen', installSecret: secret, pbs: { Zulrah: 75 } });
    const afterFasterLookup = await app.request('/api/players/blitzen');
    expect((await afterFasterLookup.json()).pbs[0].updatedAt).not.toBe(firstUpdatedAt);
  });

  it('rejects a resync with a different secret', async () => {
    await syncRequest({
      accountHash: 'acct-1',
      displayName: 'Blitzen',
      installSecret: 'a'.repeat(20),
      pbs: { Zulrah: 80 },
    });
    const res = await syncRequest({
      accountHash: 'acct-1',
      displayName: 'Blitzen',
      installSecret: 'b'.repeat(20),
      pbs: { Zulrah: 80 },
    });
    expect(res.status).toBe(409);
    const json = await res.json();
    const attempts = await db.select().from(syncAttempts).orderBy(asc(syncAttempts.id));
    expect(attempts).toHaveLength(2);
    expect(attempts[1]).toMatchObject({
      outcome: 'install_secret_mismatch',
      httpStatus: 409,
      receivedCount: 1,
      eligibleCount: 1,
      updatedCount: null,
    });
    expect(json).toMatchObject({
      code: 'RECOVERY_PENDING',
      recoveryId: attempts[1].recoveryCandidateId,
    });
    expect(json.syncAttemptId).toBe(attempts[1].id);
  });

  it('does not let a wrong secret burn the victim quota', async () => {
    const victim = { accountHash: 'victim-acct', displayName: 'Synthetic Victim', installSecret: 'v'.repeat(20), pbs: { Zulrah: 80 } };
    expect((await syncRequest(victim)).status).toBe(200);
    let attack;
    for (let i = 0; i < 31; i += 1) {
      attack = await syncRequest({ ...victim, installSecret: 'attacker-secret-0001', pbs: { Zulrah: 70 } });
    }
    expect(attack?.status).toBe(429);
    const res = await syncRequest({ ...victim, pbs: { Zulrah: 79 } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ updated: 1 });
  }, 120_000);

  it.each([{}, { 'not a boss': 5 }])('defers a new player with no eligible PBs: %j', async (pbs) => {
    const body = { accountHash: 'empty-first', displayName: 'Synthetic Empty', installSecret: 'e'.repeat(20), pbs };
    const res = await syncRequest(body);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, playerId: null, received: Object.keys(pbs).length, updated: 0, syncAttemptId: null });
    expect(await db.select().from(players)).toHaveLength(0);
    expect(await db.select().from(syncAttempts)).toHaveLength(0);
    const created = await syncRequest({ ...body, pbs: { Zulrah: 80 } });
    expect(created.status).toBe(200);
    const json = await created.json();
    expect(json).toMatchObject({ playerId: expect.any(Number), updated: 1 });
    const existing = await syncRequest({ ...body, pbs: { 'not a boss': 5 } });
    expect(existing.status).toBe(200);
    expect(await existing.json()).toMatchObject({ playerId: json.playerId });
  });

  it('caps one IP, honors header priority, and leaves another IP available', async () => {
    const body = (i: number) => ({ accountHash: `ip-limit-${i}`, displayName: `Synthetic IP ${i}`, installSecret: 'i'.repeat(20), pbs: { Zulrah: 80 } });
    for (let i = 0; i < 120; i += 1) {
      expect((await syncRequest(body(i), { 'x-forwarded-for': '203.0.113.9' })).status).toBe(200);
    }
    const selectSpy = vi.spyOn(db, 'select');
    const res = await syncRequest(body(120), { 'x-forwarded-for': '203.0.113.9' });
    expect(res.status).toBe(429);
    const json = await res.json();
    expect(json.error).not.toContain('for this account');
    expect(json.syncAttemptId).toBeNull();
    expect(selectSpy).not.toHaveBeenCalled();
    selectSpy.mockRestore();
    expect((await syncRequest(body(120), { 'x-forwarded-for': '198.51.100.7' })).status).toBe(200);
    expect((await syncRequest(body(121), { 'x-vercel-forwarded-for': '203.0.113.9', 'x-forwarded-for': '198.51.100.8' })).status).toBe(429);
  }, 120_000);

  it('does not add keys or reset an exhausted IP bucket during a credential flood', async () => {
    const ip = '203.0.113.40';
    for (let i = 0; i < 120; i += 1) isRateLimited(`sync-ip:${ip}`, undefined, 120);
    const keyCount = rateLimiterKeyCount();
    const selectSpy = vi.spyOn(db, 'select');
    try {
      for (let i = 0; i < 10_500; i += 1) {
        const res = await syncRequest({
          accountHash: `ip-flood-${i}`,
          displayName: 'Synthetic Flood',
          installSecret: `synthetic-flood-secret-${i}`,
          pbs: { Zulrah: 80 },
        }, { 'x-forwarded-for': ip });
        expect(res.status).toBe(429);
        expect(await res.json()).toEqual({
          error: 'Too many sync requests from this network, slow down.',
          syncAttemptId: null,
        });
        expect(rateLimiterKeyCount()).toBe(keyCount);
      }
      expect(selectSpy).not.toHaveBeenCalled();
    } finally {
      selectSpy.mockRestore();
    }
  }, 120_000);

  it('counts credential denials toward the IP cap', async () => {
    const victim = { accountHash: 'ip409-victim', displayName: 'Synthetic Denial', installSecret: 'v'.repeat(20), pbs: { Zulrah: 80 } };
    expect((await syncRequest(victim)).status).toBe(200);
    const headers = { 'x-forwarded-for': '203.0.113.20' };
    expect((await syncRequest({ ...victim, installSecret: 'wrong-secret-00001' }, headers)).status).toBe(409);
    for (let i = 0; i < 119; i += 1) {
      expect((await syncRequest({ ...victim, accountHash: `ip409-${i}`, displayName: `Synthetic Denial ${i}` }, headers)).status).toBe(200);
    }
    expect((await syncRequest({ ...victim, accountHash: 'ip409-over' }, headers)).status).toBe(429);
  }, 120_000);

  it('allows two accounts on one IP', async () => {
    for (let i = 0; i < 6; i += 1) {
      expect((await syncRequest({ accountHash: `shared-ip-${i % 2}`, displayName: `Synthetic Shared ${i % 2}`, installSecret: 's'.repeat(20), pbs: { Zulrah: 80 - i } }, { 'x-forwarded-for': '203.0.113.30' })).status).toBe(200);
    }
  });

  it('fails open without a forwarding header or with an empty header', async () => {
    for (let i = 0; i < 122; i += 1) {
      expect((await syncRequest({ accountHash: `no-ip-${i}`, displayName: `Synthetic No IP ${i}`, installSecret: 'n'.repeat(20), pbs: { Zulrah: 80 } }, i === 121 ? { 'x-forwarded-for': '' } : {})).status).toBe(200);
    }
  }, 120_000);

  it('rate-limits after too many requests for the same account', async () => {
    const secret = 'a'.repeat(20);
    for (let i = 0; i < 30; i += 1) {
      await syncRequest({
        accountHash: 'acct-1',
        displayName: 'Blitzen',
        installSecret: secret,
        pbs: { [`unsupported-${i}`]: 1 },
      });
    }
    const res = await syncRequest({
      accountHash: 'acct-1',
      displayName: 'Blitzen',
      installSecret: secret,
      pbs: { 'unsupported-rate-limit': 1 },
    });
    expect(res.status).toBe(429);
    const json = await res.json();
    const attempts = await db.select().from(syncAttempts).orderBy(asc(syncAttempts.id));
    expect(attempts).toHaveLength(0);
    expect(json.syncAttemptId).toBeNull();

    const selectSpy = vi.spyOn(db, 'select');
    const shedWithoutDatabase = await syncRequest({
      accountHash: 'acct-1',
      displayName: 'Blitzen',
      installSecret: secret,
      pbs: { 'another-unsupported-rate-limit': 1 },
    });
    expect(shedWithoutDatabase.status).toBe(429);
    expect(await shedWithoutDatabase.json()).toMatchObject({ syncAttemptId: null });
    expect(selectSpy).not.toHaveBeenCalled();
    selectSpy.mockRestore();
  }, 15_000);

  // `upsertPbs` classifies each changed boss as inserted (first PB ever
  // recorded for that boss) or improved (an existing PB beaten by a faster
  // time), using Postgres's `xmax = 0` trick. This test only exercises the
  // classification itself, at the `upsertPbs` level - the invalidation-tag
  // truth table built on top of this classification (e.g. skipping `stats`
  // on a mere improvement) is covered separately by the
  // "cache invalidation truth table" describe block below.
  it('classifies a changed boss as inserted on first sync and improved on a faster resync', async () => {
    const [player] = await db
      .insert(players)
      .values({
        accountHash: 'upsert-pbs-probe',
        displayName: 'Upsert Probe',
        displayNameLower: 'upsert probe',
        installSecretHash: 'x',
        updatedAt: new Date(),
      })
      .returning({ id: players.id });
    const playerId = player.id;

    const inserted = await upsertPbs(playerId, new Map([['zulrah', 80]]));
    expect(inserted).toEqual({ insertedBosses: ['zulrah'], improvedBosses: [] });

    const improved = await upsertPbs(playerId, new Map([['zulrah', 75]]));
    expect(improved).toEqual({ insertedBosses: [], improvedBosses: ['zulrah'] });

    // An equal-or-slower resync changes nothing, so the boss is neither
    // inserted nor improved.
    const noOp = await upsertPbs(playerId, new Map([['zulrah', 90]]));
    expect(noOp).toEqual({ insertedBosses: [], improvedBosses: [] });
  });

  it('still reports the correct total `updated` count for a mixed insert+improve batch', async () => {
    const secret = 'a'.repeat(20);
    await syncRequest({
      accountHash: 'insert-vs-improve',
      displayName: 'Insert Vs Improve',
      installSecret: secret,
      pbs: { Zulrah: 80 },
    });

    const mixed = await syncRequest({
      accountHash: 'insert-vs-improve',
      displayName: 'Insert Vs Improve',
      installSecret: secret,
      // Vorkath is a brand-new boss (insert); Zulrah is a faster resync
      // (improvement). Both must still be counted in `updated`.
      pbs: { Zulrah: 75, Vorkath: 70 },
    });
    expect((await mixed.json()).updated).toBe(2);
  });

  it('opportunistically removes sync attempts older than 90 days', async () => {
    const res = await syncRequest({
      accountHash: 'retention-account',
      displayName: 'Retention Test',
      installSecret: 'a'.repeat(20),
      pbs: { Zulrah: 80 },
    });
    const { syncAttemptId } = await res.json();

    await db
      .update(syncAttempts)
      .set({ createdAt: new Date(Date.now() - 91 * 24 * 60 * 60 * 1000) })
      .where(eq(syncAttempts.id, syncAttemptId));

    await pruneExpiredSyncAttempts(100);

    const remaining = await db.select().from(syncAttempts);
    expect(remaining).toEqual([]);
  });

  describe('cache invalidation truth table', () => {
    const originalVercel = process.env.VERCEL;

    beforeEach(() => {
      process.env.VERCEL = '1';
      mocks.invalidateByTag.mockReset();
    });

    afterEach(() => {
      if (originalVercel === undefined) {
        delete process.env.VERCEL;
      } else {
        process.env.VERCEL = originalVercel;
      }
    });

    function invalidatedTags(): string[] {
      return mocks.invalidateByTag.mock.calls.flatMap((call) => call[0] as string[]);
    }

    it('invalidates every boss leaderboard the player is on when they rename', async () => {
      const identity = { accountHash: 'renaming-account', installSecret: 'a'.repeat(20) };
      await syncRequest({ ...identity, displayName: 'Old Name', pbs: { Vorkath: 80, Zulrah: 90 } });
      mocks.invalidateByTag.mockReset();

      const res = await syncRequest({ ...identity, displayName: 'New Name', pbs: { Vorkath: 80 } });
      expect((await res.json()).updated).toBe(0);

      const tags = invalidatedTags();
      expect(tags).toContain(bossCacheTag('vorkath'));
      expect(tags).toContain(bossCacheTag('zulrah'));
    });

    it('invalidates bossList and search when a globally-new boss key is inserted', async () => {
      const secret = 'a'.repeat(20);
      // Establish the player on one boss first, so the later sync below is
      // neither a new-player creation nor a rename - isolating the
      // globally-new-boss logic under test from metadataChanged/created,
      // which would otherwise push search/stats on their own and let this
      // test pass even if the globally-new logic were deleted entirely.
      await syncRequest({
        accountHash: 'globally-new-account',
        displayName: 'Globally New',
        installSecret: secret,
        pbs: { Vorkath: 200 },
      });

      mocks.invalidateByTag.mockReset();

      // "Amoxliatl" has never appeared in personal_bests for any player in
      // the test database (truncateAll runs before each test), so this is a
      // genuinely globally-new boss key.
      const res = await syncRequest({
        accountHash: 'globally-new-account',
        displayName: 'Globally New',
        installSecret: secret,
        pbs: { Amoxliatl: 55 },
      });
      expect(res.status).toBe(200);
      expect((await res.json()).updated).toBe(1);

      const tags = invalidatedTags();
      expect(tags).toContain(cacheTags.bossList);
      expect(tags).toContain(cacheTags.search);
      expect(tags).toContain(cacheTags.stats);
    });

    it('does not invalidate bossList, search, or stats when only improving an existing (non-globally-new) boss', async () => {
      const secret = 'a'.repeat(20);
      // Seed another player with the same boss key first, so it is not
      // globally new by the time our subject player syncs it.
      await syncRequest({
        accountHash: 'seed-account',
        displayName: 'Seed Player',
        installSecret: secret,
        pbs: { Zulrah: 80 },
      });
      await syncRequest({
        accountHash: 'improve-account',
        displayName: 'Improve Player',
        installSecret: secret,
        pbs: { Zulrah: 80 },
      });

      mocks.invalidateByTag.mockReset();

      const improved = await syncRequest({
        accountHash: 'improve-account',
        displayName: 'Improve Player',
        installSecret: secret,
        pbs: { Zulrah: 70 },
      });
      expect(improved.status).toBe(200);
      const improvedJson = await improved.json();
      expect(improvedJson.updated).toBe(1);

      const tags = invalidatedTags();
      expect(tags).not.toContain(cacheTags.bossList);
      expect(tags).not.toContain(cacheTags.search);
      expect(tags).not.toContain(cacheTags.stats);
      // Positive half: an improvement must still invalidate the per-boss and
      // per-player tags, so a total-breakage bug (e.g. an empty tag array)
      // doesn't slip through by only ever checking for absence.
      expect(tags).toContain(bossCacheTag('zulrah'));
      expect(tags).toContain(playerIdCacheTag(improvedJson.playerId));
      expect(tags).toContain(cacheTags.recentSyncs);
      // This is the cross-player rank-staleness case dual-tagging exists for:
      // another player's profile may be tagged either exact or bucket, and
      // an improvement from a DIFFERENT player must invalidate both so
      // neither scheme is left stale.
      expect(tags).toContain(profileBossExactCacheTag('zulrah'));
      expect(tags).toContain(profileBossBucketCacheTag('zulrah'));
    });

    it('invalidates stats but not bossList/search for a player-first-time (not globally-new) boss insertion', async () => {
      const secret = 'a'.repeat(20);
      // Seed another player with the boss key first, so it already exists
      // globally by the time our subject player inserts their own first PB
      // for it.
      await syncRequest({
        accountHash: 'seed-account-2',
        displayName: 'Seed Player Two',
        installSecret: secret,
        pbs: { Zulrah: 80 },
      });

      // Establish the subject player on an unrelated boss first, so their
      // later Zulrah sync is neither a new-player creation nor a rename -
      // isolating the "boss inserted but not globally new" case from the
      // unconditional search/stats invalidation those trigger.
      await syncRequest({
        accountHash: 'new-to-boss-account',
        displayName: 'New To Boss',
        installSecret: secret,
        pbs: { Vorkath: 200 },
      });

      mocks.invalidateByTag.mockReset();

      const inserted = await syncRequest({
        accountHash: 'new-to-boss-account',
        displayName: 'New To Boss',
        installSecret: secret,
        pbs: { Zulrah: 75 },
      });
      expect(inserted.status).toBe(200);
      const insertedJson = await inserted.json();
      expect(insertedJson.updated).toBe(1);

      const tags = invalidatedTags();
      expect(tags).toContain(cacheTags.stats);
      expect(tags).not.toContain(cacheTags.bossList);
      expect(tags).not.toContain(cacheTags.search);
      // Positive half: this insertion must still invalidate the per-boss and
      // per-player tags, so a total-breakage bug doesn't slip through by
      // only ever checking for absence.
      expect(tags).toContain(bossCacheTag('zulrah'));
      expect(tags).toContain(playerIdCacheTag(insertedJson.playerId));
    });

    it('invalidates both the exact and bucket profile tags for a changed boss', async () => {
      const secret = 'a'.repeat(20);
      const res = await syncRequest({
        accountHash: 'exact-and-bucket-account',
        displayName: 'Exact And Bucket',
        installSecret: secret,
        pbs: { Zulrah: 80 },
      });
      expect(res.status).toBe(200);
      expect((await res.json()).updated).toBe(1);

      const tags = invalidatedTags();
      expect(tags).toContain(profileBossExactCacheTag('zulrah'));
      expect(tags).toContain(profileBossBucketCacheTag('zulrah'));
    });
  });
});


describe('sync junk input regression', () => {
  const identity = { accountHash: 'hardening-account', displayName: 'Hardening Player', installSecret: 'hardening-secret-0001' };

  it.each([false, true])('drops overflow for an existing player: %s', async (existing) => {
    if (existing) expect((await syncRequest({ ...identity, pbs: { Zulrah: 81 } })).status).toBe(200);
    const res = await syncRequest({ ...identity, pbs: { Zulrah: 80, Vorkath: 1e39 } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ received: 2, updated: 1 });
    expect(await db.select({ boss: personalBests.boss, time: personalBests.timeSeconds }).from(personalBests))
      .toEqual([{ boss: 'zulrah', time: 80 }]);
  });

  it('drops coercible non-number PBs', async () => {
    const res = await syncRequest({ ...identity, pbs: { Zulrah: true, Vorkath: '0x10', Nex: [7] } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ updated: 0 });
    expect(await db.select().from(personalBests)).toEqual([]);
  });

  it.each([
    { 'nexxx junk': 80, Zulrah: 80 },
    { ['x'.repeat(129)]: 80, ['Vor\u0000kath']: 70, Zulrah: 80 },
  ])('stores only valid keys from %j', async (pbs) => {
    expect((await syncRequest({ ...identity, pbs })).status).toBe(200);
    expect(await db.select({ boss: personalBests.boss }).from(personalBests)).toEqual([{ boss: 'zulrah' }]);
  });

  it('warns for only the first five dropped tracked variants without credentials', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const pbs = { Zulrah: 80, ...Object.fromEntries(Array.from({ length: 7 }, (_, i) => [`nex - fastest room (${i + 10} players)`, 60])) };
      expect((await syncRequest({ ...identity, pbs })).status).toBe(200);
      expect(warn).toHaveBeenCalledTimes(5);
      for (const [index, call] of warn.mock.calls.entries()) {
        expect(call).toEqual(['Dropped untracked variant of a tracked boss', {
          displayName: identity.displayName, boss: `nex - fastest room (${index + 10} players)`,
        }]);
        expect(JSON.stringify(call)).not.toContain(identity.accountHash);
        expect(JSON.stringify(call)).not.toContain(identity.installSecret);
      }
      expect(await db.select({ boss: personalBests.boss }).from(personalBests)).toEqual([{ boss: 'zulrah' }]);
    } finally { warn.mockRestore(); }
  });

  it.each([
    ['accountHash', 'x'.repeat(65)], ['displayName', 'x'.repeat(65)],
    ['accountHash', 'A\u0000B'], ['displayName', 'A\u0000B'],
    ['pbs', Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`junk${i}`, 80]))],
  ])('rejects invalid request field %s', async (field, value) => {
    const res = await syncRequest({ ...identity, pbs: {}, [field as string]: value });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toContain(field);
    expect(await db.select().from(players)).toEqual([]);
  });

  it('accepts 64-character fields and exactly 500 keys', async () => {
    const pbs = { Zulrah: 80, ...Object.fromEntries(Array.from({ length: 499 }, (_, i) => [`junk${i}`, 80])) };
    const res = await syncRequest({ ...identity, accountHash: 'a'.repeat(64), displayName: 'd'.repeat(64), pbs });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ received: 500, updated: 1 });
  });
});
