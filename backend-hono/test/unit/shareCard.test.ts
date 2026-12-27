import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BOSS_BANNERS, bossFamily, bossVariant, cardVersion, playerSummary, canonicalUrl, formatTime, resolveBossSlug, shareHtml, validHighlight,
} from '../../src/lib/shareCard.js';
import { fitFont, fitTime, loadBanner, loadIcon, renderCard, statsText } from '../../src/lib/shareImage.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([
  ['doom of mokhaiotl - delve 1', 'Delve 1'],
  ['theatre of blood - entry - fastest overall (3 player)', 'Entry - Fastest Overall (3 Player)'],
  ['vorkath', ''],
])('extracts the variant of %s', (boss, expected) => {
  expect(bossVariant(boss)).toBe(expected);
});

it.each([
  [39, 6, ['39', 'PBs', '6', 'in top 25']],
  [1, 0, ['1 PB tracked']],
  [2, 0, ['2 PBs tracked']],
  [1, 1, ['1', 'PB', '1', 'in top 25']],
] as const)('formats the stats for %i PBs and %i top finishes', (count, top25, expected) => {
  expect(statsText(count, top25)).toEqual(expected);
});

it('fits the name and rank without enlarging short text', () => {
  expect(fitFont(160, 1096, 1300)).toBe(134);
  expect(fitFont(107, 212, 180)).toBe(107);
  expect(fitFont(107, 212, 300)).toBe(75);
});

it('widens the time column before shrinking the font', () => {
  expect(fitTime(200)).toEqual({ width: 250, fontSize: 100 });
  expect(fitTime(310)).toEqual({ width: 310, fontSize: 100 });
  expect(fitTime(520)).toEqual({ width: 400, fontSize: 76 });
});

describe('formatTime', () => {
  it('formats sub-minute times', () => {
    expect(formatTime(5)).toBe('0:05');
  });

  it('formats minute times', () => {
    expect(formatTime(80)).toBe('1:20');
    expect(formatTime(1238)).toBe('20:38');
  });

  it('formats hour-plus times as h:mm:ss', () => {
    expect(formatTime(3725)).toBe('1:02:05');
  });

  it('keeps two decimals only for fractional seconds', () => {
    expect(formatTime(94.2)).toBe('1:34.20');
    expect(formatTime(118.4)).toBe('1:58.40');
    expect(formatTime(90)).toBe('1:30');
  });
});

it.each([
  [' The Gauntlet - Solo ', 'gauntlet'],
  ['The Whisperer (Awakened)', 'whisperer'],
  ["TzHaar-Ket-Rak's Sixth Challenge", 'tztok_jad'],
  ['Sol Heredit', 'fortis_colosseum'],
  [' ', undefined],
])('resolves %s', (boss, expected) => {
  expect(resolveBossSlug(boss)).toBe(expected);
});

const card = { displayName: 'Tie Tester B', boss: 'vorkath', timeSeconds: 58.2, rank: 2 };

const summary = { displayName: card.displayName, count: 4, top25: 2, best: card };
const leader = { ...card, rank: 1, total: 8 };
const playerPath = '/player/Tie%20Tester%20B';

it.each([
  ['best time', summary, { ...summary, best: { ...card, timeSeconds: 55 } }, playerPath],
  ['top25', summary, { ...summary, top25: 3 }, playerPath],
  ['count', summary, { ...summary, count: 5 }, playerPath],
  ['leader time', leader, { ...leader, timeSeconds: 55 }, '/boss/vorkath'],
  ['highlight rank', card, { ...card, rank: 3 }, '/boss/vorkath', card.displayName],
] as const)('changes both image URLs with %s', (_, before, after, path, highlight?: string) => {
  const images = (html: string) => Array.from(
    html.matchAll(/"(?:og|twitter):image" content="([^"]+)"/g), match => match[1].replaceAll('&amp;', '&'),
  );
  const oldUrls = images(shareHtml(before, path, highlight));
  const newUrls = images(shareHtml(after, path, highlight));
  expect(newUrls[0]).not.toBe(oldUrls[0]);
  for (const urls of [oldUrls, newUrls]) {
    expect(urls).toEqual([urls[0], urls[0]]);
    expect(urls[0]).toMatch(highlight ? /[?]highlight=Tie%20Tester%20B&v=[a-f0-9]{10}$/ : /[?]v=[a-f0-9]{10}$/);
  }
});

it('versions drawn fields and design deterministically, ignoring leaderboard size', () => {
  const version = cardVersion(leader);
  expect(version).toMatch(/^[a-f0-9]{10}$/);
  expect(cardVersion({ ...leader })).toBe(version);
  expect(cardVersion({ ...leader, total: 9 })).toBe(version);
  expect(cardVersion(leader, 'new design')).not.toBe(version);
});

it('keeps base raids visible, taking the lowest rank and then earliest boss key', () => {
  const base = { ...card, boss: 'chambers of xeric', rank: 1 };
  const variant = { ...base, boss: 'chambers of xeric - fastest overall (solo)' };
  const summary = playerSummary(card.displayName, [
    { ...card, rank: 25 }, variant, base, { ...card, boss: 'zulrah', rank: 26 },
  ])!;
  expect(summary).toEqual({ displayName: card.displayName, count: 4, top25: 3, best: base });
  expect(playerSummary(card.displayName, [])).toBeUndefined();
  expect(playerSummary(card.displayName, [{ ...card, boss: 'dagannoth prime', rank: 1 }, ...[base]])!.best).toEqual(base);
  expect(playerSummary(card.displayName, [{ ...card, boss: 'dagannoth prime' }])).toBeUndefined();
  const html = shareHtml(summary, '/player/Tie%20Tester%20B');
  expect(html).toContain('property="og:title" content="Tie Tester B · OSRS PB Tracker"');
  expect(html).not.toContain('og:image:alt');
});

it.each([
  ['doom of mokhaiotl - delve 8', 'Doom Of Mokhaiotl'],
  ['tombs of amascut - expert mode - team size 8', 'Tombs Of Amascut'],
  ['vorkath', 'Vorkath'],
])('shows the family for %s', (boss, expected) => {
  expect(bossFamily(boss)).toBe(expected);
});

it('mirrors every frontend boss banner', async () => {
  const source = await readFile('../frontend/src/lib/bossBanners.ts', 'utf8');
  const entries = source.matchAll(/^\s*(\w+): '(\/banners\/[^']+)'/gm);
  expect(BOSS_BANNERS).toEqual(Object.fromEntries(Array.from(entries, ([, slug, path]) => [slug, path])));
});

it('escapes all five HTML delimiters in metadata and encodes URL components', () => {
  const html = shareHtml({ ...card, displayName: '"<>&\'' }, '/boss/vorkath', card.displayName);
  expect(html).toContain('content="&quot;&lt;&gt;&amp;&#39; - Vorkath PB 0:58.20"');
  expect(html).not.toContain('"<>&\'');
  expect(html).toMatch(/card[.]png[?]highlight=Tie%20Tester%20B&amp;v=[a-f0-9]{10}"/);
});

it.each([
  ['Tie Tester B · OSRS PB Tracker', shareHtml(playerSummary(card.displayName, [card])!, '/player/Tie%20Tester%20B')],
  ['Tie Tester B - Vorkath PB 0:58.20', shareHtml(card, '/boss/vorkath', card.displayName)],
  ['Vorkath leaderboard - OSRS PB Tracker', shareHtml({ ...card, rank: 1, total: 8 }, '/boss/vorkath')],
])('shares only a title and image for %s', (title, html) => {
  expect(html).toContain(`<title>${title}</title>`);
  expect(html).toContain(`property="og:title" content="${title}"`);
  expect(html).toContain(`name="twitter:title" content="${title}"`);
  expect(html).toContain('property="og:image"');
  expect(html).toContain('name="twitter:card" content="summary_large_image"');
  expect(html).not.toMatch(/og:description|twitter:description|og:site_name|name="description"/);
});

it.each([
  ['?x=1', ''],
  ['?highlight=', ''],
  ['?highlight=NoSuchPlayerZZ', ''],
  ['?highlight=a<', ''],
  ['?highlight=a&x=1', '?highlight=a'],
  ['?highlight=%20Tie+Tester+B%20', '?highlight=Tie%20Tester%20B'],
])('canonicalizes %s', (query, expected) => {
  const name = validHighlight(new URLSearchParams(query));
  expect(canonicalUrl('/boss/vorkath', name)).toBe('https://www.osrspb.com/boss/vorkath' + expected);
});

it('rejects the SPA fallback once per asset', async () => {
  const fetch = vi.fn().mockResolvedValue(new Response('<html>', { headers: { 'Content-Type': 'text/html' } }));
  vi.stubGlobal('fetch', fetch);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  expect(await loadIcon('nex')).toBeUndefined();
  expect(await loadIcon('nex')).toBeUndefined();
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn).toHaveBeenCalledWith('/boss-icons/nex.png');
});

it.each([
  ['sarachnis', () => Promise.reject(new Error('timeout'))],
  ['obor', async () => new Response('busy', { status: 503 })],
])('retries %s after a cooldown when its fetch fails transiently', async (boss, fail) => {
  const now = Date.now();
  const clock = vi.spyOn(Date, 'now').mockReturnValue(now);
  const fetch = vi.fn().mockImplementationOnce(fail)
    .mockImplementation(async () => new Response('png', { headers: { 'Content-Type': 'image/png' } }));
  vi.stubGlobal('fetch', fetch);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  expect(await loadIcon(boss)).toBeUndefined();
  expect(await loadIcon(boss)).toBeUndefined();
  expect(fetch).toHaveBeenCalledTimes(1);
  clock.mockReturnValue(now + 60_000);
  expect(await loadIcon(boss)).toBeDefined();
  expect(fetch).toHaveBeenCalledTimes(2);
});

function expectPng(png: Buffer) {
  expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  expect(png.toString('ascii', 12, 16)).toBe('IHDR');
  expect(png.readUInt32BE(16)).toBe(1200);
  expect(png.readUInt32BE(20)).toBe(630);
}

it('preserves the offline boss PNG from 439cea4', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const png = Buffer.from(await renderCard(card));
  expectPng(png);
  expect(createHash('sha256').update(png).digest('hex')).toBe(
    'd0d1037255a1411b2aa255c9ab1010d64f8b45701714fdaad96ae4b43505974f',
  );
});

it('renders a plain player PNG offline with Geist', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const summary = playerSummary('WWWWWWWWWWWW', [{ ...card, rank: 40 }])!;
  expectPng(Buffer.from(await renderCard(summary)));
  expect(warn).toHaveBeenCalledWith('/banners/vorkath.png');
});

it('renders a player PNG with a tiny PNG banner', async () => {
  const tiny = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC', 'base64');
  vi.stubGlobal('fetch', async () => new Response(tiny, { headers: { 'Content-Type': 'image/png' } }));
  const summary = playerSummary(card.displayName, [{ ...card, boss: 'zulrah' }])!;
  const rendered = Buffer.from(await renderCard(summary));
  expectPng(rendered);
  expect(await loadBanner('zulrah')).toBe('data:image/png;base64,' + tiny.toString('base64'));
});

it.each([
  ['Solo', 'unmapped - solo', 83, 899],
  ['MMMMMMMMMMMM', 'wintertodt', 1000, 5025.6],
] as const)('renders a single unplaced PB for %s without banner art', async (name, boss, rank, timeSeconds) => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
  // Built directly: playerSummary drops untracked bosses, but the renderer must still cope with them.
  const summary = { displayName: name, count: 1, top25: 0, best: { boss, rank, timeSeconds } };
  expectPng(Buffer.from(await renderCard(summary)));
});

it('accepts only image/jpeg for jpg banners', async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response('jpeg', { headers: { 'Content-Type': 'image/jpeg' } }))
    .mockResolvedValueOnce(new Response('png', { headers: { 'Content-Type': 'image/png' } }));
  vi.stubGlobal('fetch', fetch);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  expect(await loadBanner('theatre of blood - hard mode')).toBe('data:image/jpeg;base64,anBlZw==');
  expect(await loadBanner('chambers of xeric')).toBeUndefined();
  expect(await loadBanner('chambers of xeric')).toBeUndefined();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(warn).toHaveBeenCalledTimes(1);
});

it('skips GIF and missing banners without fetching', async () => {
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  expect(await loadBanner('wintertodt')).toBeUndefined();
  expect(await loadBanner('unknown')).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
});
