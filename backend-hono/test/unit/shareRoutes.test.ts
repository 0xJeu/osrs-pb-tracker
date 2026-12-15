import { afterEach, expect, it, vi } from 'vitest';
import { app } from '../../src/app.js';
import players from '../../src/routes/players.js';
import leaderboard from '../../src/routes/leaderboard.js';

vi.hoisted(() => {
  process.env.DATABASE_URL ??= 'postgres://u:p@127.0.0.1:1/unit';
});

afterEach(() => {
  vi.restoreAllMocks();
});

it.each(['player/A%00', 'boss/vorkath%00', 'boss/vorkath?highlight=A&highlight=%00'])(
  'rejects NUL bytes in %s before lookup', async path => {
    const response = await app.request('/api/share/' + path);
    expect(response.status).toBe(400);
  },
);

it('uses the resolved name for a noisy highlighted PNG redirect', async () => {
  const lookup = vi.spyOn(players, 'request').mockResolvedValue(Response.json({
    displayName: 'New Name', pbs: [{ boss: 'Vorkath', rank: 2, timeSeconds: 58.2 }],
  }, { headers: { 'Vercel-Cache-Tag': 'player:1' } }));
  const path = '/api/share/boss/vorkath/card.png';
  const response = await app.request(path + '?highlight=Old+Name&x=1');
  expect(lookup).toHaveBeenCalledWith('/Old%20Name');
  expect(response.status).toBe(308);
  expect(response.headers.get('Location')).toBe('https://www.osrspb.com' + path + '?highlight=New%20Name');
  expect(response.headers.get('Vercel-Cache-Tag')).toBe('player:1');
  expect(await response.text()).toBe('');
});

it('keeps both lookup tags on ambiguous highlight fallback and omits the raw name', async () => {
  vi.spyOn(players, 'request').mockResolvedValue(Response.json({ ambiguous: true }, {
    headers: { 'Vercel-Cache-Tag': 'player-name:duplicate' },
  }));
  const lookup = vi.spyOn(leaderboard, 'request').mockResolvedValue(Response.json({
    rows: [{ displayName: 'Leader', timeSeconds: 42 }], total: 5,
  }, { headers: { 'Vercel-Cache-Tag': 'boss:vorkath' } }));
  const response = await app.request('/api/share/boss/vorkath?highlight=Duplicate');
  expect(lookup).toHaveBeenCalledWith('/vorkath?limit=1&offset=0');
  expect(response.status).toBe(200);
  expect(response.headers.get('Vercel-Cache-Tag')).toBe('player-name:duplicate,boss:vorkath');
  const html = await response.text();
  expect(html).toContain('#1 Leader in 0:42. 5 players ranked.');
  expect(html).not.toContain('Duplicate');
});

it('shares a player summary using the resolved display name and best visible time', async () => {
  vi.spyOn(players, 'request').mockResolvedValue(Response.json({
    displayName: 'New Name',
    pbs: [
      { boss: 'vorkath', rank: 2, timeSeconds: 58.2 },
      { boss: 'zulrah', rank: 1, timeSeconds: 48 },
    ],
  }, { headers: { 'Vercel-Cache-Tag': 'player:1' } }));
  const response = await app.request('/api/share/player/Old%20Name');
  expect(response.status).toBe(200);
  expect(response.headers.get('CDN-Cache-Control')).toBe('no-store');
  expect(response.headers.get('Vercel-Cache-Tag')).toBe('player:1');
  const html = await response.text();
  expect(html).toContain('New Name - OSRS PB Tracker');
  expect(html).toContain('2 PBs tracked, 1 #1 ranks. Best: Zulrah 0:48 (#1).');
  expect(html).toContain('/api/share/player/New%20Name/card.png');
  expect(html).not.toContain('Old%20Name');
});
