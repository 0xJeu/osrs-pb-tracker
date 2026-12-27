import { afterEach, expect, it, vi } from 'vitest';
import { app } from '../../src/app.js';
import { cardVersion, origin } from '../../src/lib/shareCard.js';
import * as image from '../../src/lib/shareImage.js';
import players from '../../src/routes/players.js';
import leaderboard from '../../src/routes/leaderboard.js';

vi.hoisted(() => {
  process.env.DATABASE_URL ??= 'postgres://u:p@127.0.0.1:1/unit';
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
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
  const version = cardVersion({ displayName: 'New Name', boss: 'Vorkath', rank: 2, timeSeconds: 58.2 });
  expect(response.headers.get('Location')).toBe(origin + path + '?highlight=New%20Name&v=' + version);
  expect(response.headers.get('Content-Type')).not.toBe('image/png');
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
  expect(html).toContain('Vorkath leaderboard - OSRS PB Tracker');
  expect(html).not.toContain('Duplicate');
});

it('shares a player summary using the resolved display name and best visible rank', async () => {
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
  expect(html).toContain('New Name · OSRS PB Tracker');
  expect(html).not.toContain('og:image:alt');
  expect(html).toMatch(/\/api\/share\/player\/New%20Name\/card\.png\?v=[a-f0-9]{10}"/);
  expect(html).not.toContain('Old%20Name');
});

const boss = '/api/share/boss/vorkath/card.png';
const player = '/api/share/player/New%20Name/card.png';
const highlight = '?highlight=New%20Name';
const pb = { boss: 'vorkath', rank: 2, timeSeconds: 58.2 };
const displayName = 'New Name';
const leaderUrl = boss + '?v=' + cardVersion({ ...pb, displayName: 'Leader', rank: 1 });
const highlightVersion = cardVersion({ ...pb, displayName });
const highlightUrl = boss + highlight + '&v=' + highlightVersion;
const playerUrl = player + '?v=' + cardVersion({ displayName, count: 1, top25: 1, best: pb });

function mockCards() {
  vi.spyOn(players, 'request').mockResolvedValue(Response.json({
    displayName, pbs: [pb],
  }, { headers: { 'Vercel-Cache-Tag': 'player:1' } }));
  vi.spyOn(leaderboard, 'request').mockResolvedValue(Response.json({
    rows: [{ displayName: 'Leader', timeSeconds: pb.timeSeconds }], total: 5,
  }, { headers: { 'Vercel-Cache-Tag': 'boss:vorkath' } }));
  return vi.spyOn(image, 'renderCard').mockResolvedValue(new ArrayBuffer(1));
}

it.each([
  [boss, 'boss:vorkath'], [leaderUrl, 'boss:vorkath'],
  [player, 'player:1'], [playerUrl, 'player:1'],
  [boss + highlight, 'player:1'], [highlightUrl, 'player:1'],
])('serves the tagged PNG at %s', async (path, tag) => {
  const render = mockCards();
  const response = await app.request(path);
  expect(response.status).toBe(200);
  expect(response.headers.get('Content-Type')).toBe('image/png');
  expect(response.headers.get('Vercel-Cache-Tag')).toBe(tag);
  expect(response.headers.get('CDN-Cache-Control')).toContain('max-age=60');
  expect(render).toHaveBeenCalledOnce();
});

it.each([
  [boss + '?v=stale0000a', leaderUrl],
  [boss + '?v=junk', leaderUrl],
  [leaderUrl + '&x=1', leaderUrl],
  [leaderUrl + '&v=junk', leaderUrl],
  [boss + '?v=' + highlightVersion + '&highlight=New%20Name', highlightUrl],
  [player.toLowerCase(), playerUrl],
  [playerUrl + '&x=1', playerUrl],
  ['/api/share/boss/vorkath?v=junk', '/api/share/boss/vorkath'],
])('redirects %s without rendering', async (path, target) => {
  const render = mockCards();
  const response = await app.request(path);
  expect(response.status).toBe(308);
  expect(response.headers.get('Location')).toBe(origin + target);
  expect(await response.text()).toBe('');
  expect(render).not.toHaveBeenCalled();
});

it('drops v without generating a version for a missing card', async () => {
  vi.spyOn(players, 'request').mockResolvedValue(new Response(null, { status: 404 }));
  const response = await app.request(playerUrl);
  expect(response.status).toBe(308);
  expect(response.headers.get('Location')).toBe(origin + player.toLowerCase());
  expect(response.headers.get('Content-Type')).not.toBe('image/png');
  expect(await response.text()).toBe('');
});

it('caches a PNG only briefly when an asset fetch fails', async () => {
  vi.spyOn(leaderboard, 'request').mockResolvedValue(Response.json({
    rows: [{ displayName: 'Leader', timeSeconds: 42 }], total: 5,
  }, { headers: { 'Vercel-Cache-Tag': 'boss:vorkath' } }));
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('timeout')));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const response = await app.request('/api/share/boss/vorkath/card.png');
  expect(response.status).toBe(200);
  expect(response.headers.get('Vercel-CDN-Cache-Control')).toBe('public, max-age=60, stale-while-revalidate=0');
  expect(response.headers.get('CDN-Cache-Control')).toBe('public, max-age=30, stale-while-revalidate=0');
  expect(response.headers.get('Vercel-Cache-Tag')).toBe('boss:vorkath');
});
