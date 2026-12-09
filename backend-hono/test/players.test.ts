import { describe, expect, it, vi } from 'vitest';
import { app } from '../src/app.js';
import { db } from '../src/db/client.js';
import { personalBests } from '../src/db/schema.js';
import { resetProfileBucketFallbackMetric } from '../src/lib/cache.js';
import { insertTestPlayerWithPb } from './helpers.js';

describe('GET /api/players/:name', () => {
  it.each(['/api/players/ab%00', '/api/players/%00'])('rejects NUL bytes without shared caching: %s', async (url) => {
    const response = await app.request(url);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: expect.any(String) });
    expect(response.headers.get('vercel-cdn-cache-control')).toBeNull();
    expect(response.headers.get('cdn-cache-control')).toBeNull();
    expect(response.headers.get('vercel-cache-tag')).toBeNull();
  });

  it('ranks tied PBs by their exact leaderboard position', async () => {
  const first = await insertTestPlayerWithPb({
    boss: 'zulrah', timeSeconds: 60, displayName: 'First',
    updatedAt: new Date('2026-07-01T00:00:00.000Z'),
  });
  const second = await insertTestPlayerWithPb({
    boss: 'zulrah', timeSeconds: 60, displayName: 'Second',
    updatedAt: new Date('2026-07-02T00:00:00.000Z'),
  });
    for (const [player, rank] of [[first, 1], [second, 2]] as const) {
      const res = await app.request(`/api/players/${player.displayName}`);
      const json = await res.json();
      expect(json.pbs).toEqual([expect.objectContaining({ boss: 'zulrah', rank })]);
    }
  });

  it('returns 404 for an unknown player', async () => {
    const res = await app.request('/api/players/Nobody?ignored=true');
    expect(res.status).toBe(404);
    expect(res.headers.get('vercel-cdn-cache-control')).toBe(
      'public, max-age=3600, stale-while-revalidate=86400'
    );
    expect(res.headers.get('cdn-cache-control')).toBe(
      'public, max-age=60, stale-while-revalidate=300'
    );
    expect(res.headers.get('vercel-cache-tag')).toBe('player-name:nobody');
  });

  it('returns a single player with their PBs', async () => {
    await insertTestPlayerWithPb({ boss: 'zulrah', timeSeconds: 80, displayName: 'Blitzen' });
    const res = await app.request('/api/players/blitzen');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate');
    expect(res.headers.get('vercel-cdn-cache-control')).toBe(
      'public, max-age=86400, stale-while-revalidate=604800'
    );
    expect(res.headers.get('cdn-cache-control')).toBe(
      'public, max-age=60, stale-while-revalidate=300'
    );
    expect(res.headers.get('vercel-cache-tag')).toContain('player-name:blitzen');
    expect(res.headers.get('vercel-cache-tag')).toContain('player-id:');
    expect(res.headers.get('vercel-cache-tag')).toContain('profile-boss:zulrah');
    const json = await res.json();
    expect(json.displayName).toBe('Blitzen');
    expect(json.pbs).toEqual([{ boss: 'zulrah', timeSeconds: 80, updatedAt: expect.any(String), rank: 1 }]);
  });

  it('tags a normal-sized profile with exact per-boss tags, not bucket tags, and stays well under the 128-tag cap', async () => {
    const player = await insertTestPlayerWithPb({ boss: 'zulrah', timeSeconds: 80, displayName: 'Blitzen' });
    const bosses = ['vorkath', 'phantom muspah', 'the whisperer', 'duke sucellus'];
    await db.insert(personalBests).values(
      bosses.map((boss) => ({
        playerId: player.id,
        boss,
        timeSeconds: 100,
        updatedAt: new Date(),
      }))
    );

    const res = await app.request('/api/players/blitzen');
    expect(res.status).toBe(200);
    const tags = (res.headers.get('vercel-cache-tag') ?? '').split(',');

    const allBosses = ['zulrah', ...bosses];
    for (const boss of allBosses) {
      expect(tags).toContain(`profile-boss:${encodeURIComponent(boss)}`);
    }
    expect(tags.some((tag) => tag.startsWith('profile-boss-bucket:'))).toBe(false);
    expect(tags.length).toBeLessThan(128);
  });

  it('logs only a sampled credential-free counter when an oversized profile falls back to bucket tags', async () => {
    const originalVercel = process.env.VERCEL;
    process.env.VERCEL = '1';
    resetProfileBucketFallbackMetric();
    const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => undefined);

    try {
      const player = await insertTestPlayerWithPb({
        boss: 'boss-0',
        timeSeconds: 80,
        displayName: 'Fallback Probe',
        accountHash: 'fallback-probe-account',
      });
      await db.insert(personalBests).values(
        Array.from({ length: 125 }, (_, index) => ({
          playerId: player.id,
          boss: `boss-${index + 1}`,
          timeSeconds: 100,
          updatedAt: new Date(),
        }))
      );

      const exactResponse = await app.request('/api/players/fallback%20probe');
      expect(exactResponse.status).toBe(200);
      expect((exactResponse.headers.get('vercel-cache-tag') ?? '').split(',')).toHaveLength(128);
      expect(infoSpy).not.toHaveBeenCalled();

      await db.insert(personalBests).values({
        playerId: player.id,
        boss: 'boss-126',
        timeSeconds: 100,
        updatedAt: new Date(),
      });
      const fallbackResponse = await app.request('/api/players/fallback%20probe');
      expect(fallbackResponse.status).toBe(200);
      const fallbackTags = (fallbackResponse.headers.get('vercel-cache-tag') ?? '').split(',');
      expect(fallbackTags.some((tag) => tag.startsWith('profile-boss:'))).toBe(false);
      expect(fallbackTags.some((tag) => tag.startsWith('profile-boss-bucket:'))).toBe(true);
      expect(infoSpy).toHaveBeenCalledTimes(1);
      expect(infoSpy).toHaveBeenCalledWith(
        'Oversized profile cache bucket fallback',
        { fallbackResponses: 1 }
      );
    } finally {
      infoSpy.mockRestore();
      resetProfileBucketFallbackMetric();
      if (originalVercel === undefined) {
        delete process.env.VERCEL;
      } else {
        process.env.VERCEL = originalVercel;
      }
    }
  });

  it("includes each PB's rank on the boss leaderboard", async () => {
    await insertTestPlayerWithPb({ boss: 'zulrah', timeSeconds: 90, displayName: 'Slower', accountHash: 'a' });
    await insertTestPlayerWithPb({ boss: 'zulrah', timeSeconds: 80, displayName: 'Middle', accountHash: 'b' });
    await insertTestPlayerWithPb({ boss: 'zulrah', timeSeconds: 70, displayName: 'Fastest', accountHash: 'c' });

    const middle = await app.request('/api/players/middle');
    expect((await middle.json()).pbs).toEqual([
      { boss: 'zulrah', timeSeconds: 80, updatedAt: expect.any(String), rank: 2 },
    ]);

    const fastest = await app.request('/api/players/fastest');
    expect((await fastest.json()).pbs).toEqual([
      { boss: 'zulrah', timeSeconds: 70, updatedAt: expect.any(String), rank: 1 },
    ]);

    const slower = await app.request('/api/players/slower');
    expect((await slower.json()).pbs).toEqual([
      { boss: 'zulrah', timeSeconds: 90, updatedAt: expect.any(String), rank: 3 },
    ]);
  });

  it('returns an ambiguous match list when two players share a name', async () => {
    await insertTestPlayerWithPb({
      boss: 'zulrah',
      timeSeconds: 80,
      displayName: 'Blitzen',
      accountHash: 'a',
    });
    await insertTestPlayerWithPb({
      boss: 'vorkath',
      timeSeconds: 143,
      displayName: 'Blitzen',
      accountHash: 'b',
    });

    const res = await app.request('/api/players/blitzen');
    const json = await res.json();
    expect(json.ambiguous).toBe(true);
    expect(json.matches).toHaveLength(2);
  });
});

describe('GET /api/players/by-id/:id', () => {
  it('returns 404 for an unknown id', async () => {
    const res = await app.request('/api/players/by-id/999999');
    expect(res.status).toBe(404);
    expect(res.headers.get('vercel-cdn-cache-control')).toBe(
      'public, max-age=3600, stale-while-revalidate=86400'
    );
    expect(res.headers.get('cdn-cache-control')).toBe(
      'public, max-age=60, stale-while-revalidate=300'
    );
    expect(res.headers.get('vercel-cache-tag')).toBe('player-id:999999');
  });

  it('returns the player matching that id', async () => {
    const player = await insertTestPlayerWithPb({
      boss: 'zulrah',
      timeSeconds: 80,
      displayName: 'Blitzen',
    });
    const res = await app.request(`/api/players/by-id/${player.id}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('vercel-cdn-cache-control')).toBe(
      'public, max-age=86400, stale-while-revalidate=604800'
    );
    expect(res.headers.get('cdn-cache-control')).toBe(
      'public, max-age=60, stale-while-revalidate=300'
    );
    expect(res.headers.get('vercel-cache-tag')).toContain(`player-id:${player.id}`);
    expect((await res.json()).displayName).toBe('Blitzen');
  });

  it('normalizes numeric ids without redirecting', async () => {
    const res = await app.request('/api/players/by-id/00042?ignored=true');
    expect(res.status).toBe(404);
    expect(res.headers.get('vercel-cache-tag')).toBe('player-id:42');
  });

  it('caches invalid ids without querying', async () => {
    const res = await app.request('/api/players/by-id/not-a-number');
    expect(res.status).toBe(404);
    expect(res.headers.get('vercel-cdn-cache-control')).toBe(
      'public, max-age=3600, stale-while-revalidate=86400'
    );
    expect(res.headers.get('cdn-cache-control')).toBe(
      'public, max-age=60, stale-while-revalidate=300'
    );
  });
});
