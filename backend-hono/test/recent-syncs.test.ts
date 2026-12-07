import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { app } from '../src/app.js';
import { db } from '../src/db/client.js';
import { personalBests } from '../src/db/schema.js';
import { insertTestPlayerWithPb } from './helpers.js';

describe('GET /api/recent-syncs', () => {
  it('moves a player to the top when a sync inserts a new PB', async () => {
    async function sync(displayName: string, pbs: Record<string, number>) {
      const res = await app.request('/api/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          accountHash: `activity-${displayName}`, displayName,
          installSecret: 'a'.repeat(20), pbs,
        }),
      });
      expect(res.status).toBe(200);
    }
    await sync('Alpha', { Zulrah: 80 });
    await sync('Bravo', { Zulrah: 90 });
    await sync('Alpha', { Zulrah: 80, Vorkath: 70 });
    const res = await app.request('/api/recent-syncs?limit=10');
    const rows = await res.json() as Array<{ id: number; displayName: string; pbCount: number; updatedAt: string }>;
    expect(rows.map((row) => row.displayName)).toEqual(['Alpha', 'Bravo']);
    expect(rows[0].pbCount).toBe(2);
    const [pb] = await db.select().from(personalBests).where(and(
      eq(personalBests.playerId, rows[0].id), eq(personalBests.boss, 'vorkath')
    ));
    expect(rows[0].updatedAt).toBe(pb.updatedAt.toISOString());
  });

  it('returns an empty array when nothing is synced', async () => {
    const res = await app.request('/api/recent-syncs?limit=10');

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('public, max-age=0, must-revalidate');
    expect(res.headers.get('vercel-cdn-cache-control')).toBe(
      'public, max-age=86400, stale-while-revalidate=604800'
    );
    expect(res.headers.get('cdn-cache-control')).toBe(
      'public, max-age=60, stale-while-revalidate=300'
    );
    expect(res.headers.get('vercel-cache-tag')).toBe('recent-syncs');
    expect(await res.json()).toEqual([]);
  });

  it('returns players ordered by most recent sync time', async () => {
    const older = await insertTestPlayerWithPb({
      boss: 'zulrah',
      timeSeconds: 80,
      displayName: 'Older Sync',
      updatedAt: new Date('2026-07-04T12:00:00.000Z'),
    });
    const newer = await insertTestPlayerWithPb({
      boss: 'vorkath',
      timeSeconds: 94,
      displayName: 'Newer Sync',
      updatedAt: new Date('2026-07-05T12:00:00.000Z'),
    });

    await db.insert(personalBests).values({
      playerId: newer.id,
      boss: 'phantom muspah',
      timeSeconds: 110,
      updatedAt: new Date('2026-07-05T12:01:00.000Z'),
    });

    const res = await app.request('/api/recent-syncs?limit=10');

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([
      {
        id: newer.id,
        displayName: 'Newer Sync',
        updatedAt: '2026-07-05T12:01:00.000Z',
        pbCount: 2,
      },
      {
        id: older.id,
        displayName: 'Older Sync',
        updatedAt: '2026-07-04T12:00:00.000Z',
        pbCount: 1,
      },
    ]);
  });

  it('honors a positive limit query parameter', async () => {
    await insertTestPlayerWithPb({
      boss: 'zulrah',
      timeSeconds: 80,
      displayName: 'Older Sync',
      updatedAt: new Date('2026-07-04T12:00:00.000Z'),
    });
    const newer = await insertTestPlayerWithPb({
      boss: 'vorkath',
      timeSeconds: 94,
      displayName: 'Newer Sync',
      updatedAt: new Date('2026-07-05T12:00:00.000Z'),
    });

    const res = await app.request('/api/recent-syncs?limit=1');

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([
      {
        id: newer.id,
        displayName: 'Newer Sync',
        updatedAt: '2026-07-05T12:00:00.000Z',
        pbCount: 1,
      },
    ]);
  });

  it('defaults and clamps limits without redirecting', async () => {
    const missing = await app.request('/api/recent-syncs');
    expect(missing.status).toBe(200);

    const oversized = await app.request('/api/recent-syncs?limit=999');
    expect(oversized.status).toBe(200);
  });
});
