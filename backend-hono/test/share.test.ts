import { afterEach, expect, it, vi } from 'vitest';
import { app } from '../src/app.js';
import { cardVersion } from '../src/lib/shareCard.js';
import { bossCacheTag, playerNameCacheTag } from '../src/lib/cache.js';
import { insertManyTestPlayersWithPbs, insertTestPlayerWithPb } from './helpers.js';

const boss = '/api/share/boss/vorkath';
const player = '/api/share/player/Tie%20Tester%20B';
const highlight = '?highlight=Tie%20Tester%20B';
const origin = 'https://www.osrspb.com';

const leaderVersion = cardVersion({ boss: 'vorkath', displayName: 'Leader', timeSeconds: 50, rank: 1 });
const leaderImage = origin + boss + '/card.png?v=' + leaderVersion;

afterEach(() => {
  vi.restoreAllMocks();
});

it('shares the player, leader and highlighted PB with the source cache tags', async () => {
  await insertManyTestPlayersWithPbs([
    { boss: 'vorkath', displayName: 'Leader', accountHash: 'first', timeSeconds: 50 },
    { boss: 'vorkath', displayName: 'Tie Tester B', accountHash: 'second', timeSeconds: 58.2 },
  ]);
  for (const [path, title, tag] of [
    [player, 'Tie Tester B · OSRS PB Tracker', playerNameCacheTag('Tie Tester B')],
    [boss, 'Vorkath leaderboard - OSRS PB Tracker', bossCacheTag('vorkath')],
    [boss + highlight, 'Tie Tester B - Vorkath PB 0:58.20', playerNameCacheTag('Tie Tester B')],
  ]) {
    const response = await app.request(path);
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toMatch(/^text\/html; charset=utf-8/i);
    expect(response.headers.get('CDN-Cache-Control')).toBe('no-store');
    expect(response.headers.get('Vercel-Cache-Tag')).toContain(tag);
    const html = await response.text();
    expect(html).toContain(`property="og:title" content="${title}"`);
    expect(html).toContain(`property="og:url" content="${origin}${path.replace('/api/share', '')}"`);
    expect(html).toContain(`name="twitter:title" content="${title}"`);
    expect(html).toContain('property="og:image"');
    expect(html).toContain('name="twitter:card" content="summary_large_image"');
    expect(html).not.toMatch(/og:description|twitter:description|og:site_name|name="description"/);
  }
});

it('falls back to the canonical leader metadata when a highlight has no matching PB', async () => {
  await insertTestPlayerWithPb({ boss: 'vorkath', displayName: 'Leader', timeSeconds: 50 });
  await insertTestPlayerWithPb({ boss: 'zulrah', displayName: 'Other', timeSeconds: 80 });
  for (const name of ['Unknown', 'Other']) {
    const response = await app.request(boss + '?highlight=' + name);
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain(`property="og:image" content="${leaderImage}"`);
    expect(html).not.toContain('highlight');
  }
});

it('returns generic missing pages and empty PNG errors', async () => {
  for (const path of [player, boss, '/api/share/boss/not-a-boss']) {
    const response = await app.request(path);
    expect(response.status).toBe(404);
    const html = await response.text();
    expect(html).toContain('<title>OSRS PB Tracker</title>');
    expect(html).toContain('property="og:title" content="OSRS PB Tracker"');
    expect(html).not.toContain('og:image');
    const image = await app.request(path + '/card.png');
    expect(image.status).toBe(404);
    expect(await image.text()).toBe('');
  }
});

it('redirects noise and unresolved PNG requests before rendering', async () => {
  await insertTestPlayerWithPb({ boss: 'vorkath', displayName: 'Leader', timeSeconds: 50 });
  for (const query of ['?x=1', '?highlight=NoSuchPlayerZZ', '?highlight=Missing']) {
    const response = await app.request(boss + '/card.png' + query);
    expect(response.status).toBe(308);
    expect(response.headers.get('Location')).toBe(leaderImage);
    expect(await response.text()).toBe('');
  }
});

it('returns a tagged PNG with downstream caching', async () => {
  await insertTestPlayerWithPb({ boss: 'vorkath', displayName: 'Leader', timeSeconds: 50 });
  const original = globalThis.fetch;
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) =>
    String(input).startsWith(origin + '/') ? Promise.resolve(new Response(null, { status: 404 })) : original(input, init));
  const response = await app.request(boss + '/card.png');
  expect(response.status).toBe(200);
  expect(response.headers.get('Content-Type')).toBe('image/png');
  expect(response.headers.get('Vercel-Cache-Tag')).toContain(bossCacheTag('vorkath'));
  expect(response.headers.get('CDN-Cache-Control')).toContain('max-age=60');
});
