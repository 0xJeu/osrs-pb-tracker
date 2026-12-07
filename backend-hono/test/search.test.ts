import { describe, expect, it } from 'vitest';
import { app } from '../src/app.js';
import { insertTestPlayerWithPb } from './helpers.js';

describe('GET /api/search', () => {
  it('returns an empty array with no query', async () => {
    const res = await app.request('/api/search');
    expect(res.headers.get('vercel-cdn-cache-control')).toBe(
      'public, max-age=86400, stale-while-revalidate=604800'
    );
    expect(res.headers.get('cdn-cache-control')).toBe(
      'public, max-age=60, stale-while-revalidate=300'
    );
    expect(res.headers.get('vercel-cache-tag')).toBe('player-search');
    expect(await res.json()).toEqual([]);
  });

  it('does not query for one-character searches', async () => {
    await insertTestPlayerWithPb({ boss: 'zulrah', timeSeconds: 80, displayName: 'A Player' });
    const res = await app.request('/api/search?q=a');
    expect(await res.json()).toEqual([]);
  });

  it('returns matching display names', async () => {
    await insertTestPlayerWithPb({ boss: 'zulrah', timeSeconds: 80, displayName: 'Blitzen' });
    const res = await app.request('/api/search?q=blit');
    expect(await res.json()).toEqual(['Blitzen']);
  });

  it('does not match unrelated names', async () => {
    await insertTestPlayerWithPb({ boss: 'zulrah', timeSeconds: 80, displayName: 'Blitzen' });
    const res = await app.request('/api/search?q=zzz');
    expect(await res.json()).toEqual([]);
  });

  it('normalizes query casing and ignores unrelated parameters', async () => {
    await insertTestPlayerWithPb({ boss: 'zulrah', timeSeconds: 80, displayName: 'Blitzen' });
    const res = await app.request('/api/search?utm_source=test&q=BlIt');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(['Blitzen']);
  });

  it('returns typed player and boss results from universal search', async () => {
    await insertTestPlayerWithPb({ boss: 'phantom muspah', timeSeconds: 80, displayName: 'Muspah Fan' });
    const res = await app.request('/api/search/all?q=muspah');
    expect(res.headers.get('vercel-cache-tag')).toBe('player-search');
    expect(await res.json()).toEqual([
      { type: 'player', value: 'Muspah Fan' },
      { type: 'boss', value: 'phantom muspah' },
    ]);
  });

  it('resolves common boss aliases in universal search', async () => {
    await insertTestPlayerWithPb({ boss: 'tombs of amascut - expert - fastest overall (solo)', timeSeconds: 900, displayName: 'Raider' });
    const res = await app.request('/api/search/all?q=toa');
    expect(await res.json()).toEqual([
      { type: 'boss', value: 'tombs of amascut - expert - fastest overall (solo)' },
    ]);
  });

  it('omits legacy bosses that do not have official Jagex personal bests', async () => {
    await insertTestPlayerWithPb({ boss: 'dagannoth prime', timeSeconds: 60, displayName: 'Dag Fan' });
    await insertTestPlayerWithPb({ boss: 'prifddinas agility course', timeSeconds: 45, displayName: 'Course Fan' });

    const dagResponse = await app.request('/api/search/all?q=dag');
    expect(await dagResponse.json()).toEqual([
      { type: 'player', value: 'Dag Fan' },
    ]);

    const courseResponse = await app.request('/api/search/all?q=course');
    expect(await courseResponse.json()).toEqual([
      { type: 'player', value: 'Course Fan' },
    ]);
  });
});
