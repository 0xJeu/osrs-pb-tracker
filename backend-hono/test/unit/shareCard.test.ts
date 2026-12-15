import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  playerSummary, canonicalUrl, formatTime, resolveBossSlug, shareHtml, validHighlight,
} from '../../src/lib/shareCard.js';
import { loadIcon, renderCard } from '../../src/lib/shareImage.js';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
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

it('keeps base raids visible, taking the lowest rank and then earliest boss key', () => {
  const base = { ...card, boss: 'chambers of xeric', rank: 1 };
  const variant = { ...base, boss: 'chambers of xeric - challenge mode' };
  const summary = playerSummary(card.displayName, [card, variant, base, { ...card, boss: 'zulrah', rank: 3 }])!;
  expect(summary).toEqual({ displayName: card.displayName, count: 4, firsts: 2, rows: [base, variant, card] });
  expect(playerSummary(card.displayName, [card])?.rows).toEqual([card]);
  expect(playerSummary(card.displayName, [])).toBeUndefined();
  const html = shareHtml(summary, '/player/Tie%20Tester%20B');
  expect(html).toContain('property="og:title" content="Tie Tester B - OSRS PB Tracker"');
  expect(html).toContain('property="og:description" content="4 PBs tracked, 2 #1 ranks. Best: Chambers Of Xeric 0:58.20 (#1)."');
});

it('escapes all five HTML delimiters in metadata and encodes URL components', () => {
  const html = shareHtml({ ...card, displayName: '"<>&\'' }, '/boss/vorkath', card.displayName);
  expect(html).toContain('content="&quot;&lt;&gt;&amp;&#39; - Vorkath PB 0:58.20"');
  expect(html).not.toContain('"<>&\'');
  expect(html).toContain('card.png?highlight=Tie%20Tester%20B');
});

it('describes a PB and the leaderboard with the exact titles and descriptions', () => {
  const pb = shareHtml(card, '/boss/vorkath', card.displayName);
  expect(pb).toContain('property="og:title" content="Tie Tester B - Vorkath PB 0:58.20"');
  expect(pb).toContain('property="og:description" content="Rank #2 on the Vorkath leaderboard. OSRS PB Tracker."');
  const board = shareHtml({ ...card, rank: 1, total: 8 }, '/boss/vorkath');
  expect(board).toContain('property="og:title" content="Vorkath leaderboard - OSRS PB Tracker"');
  expect(board).toContain('property="og:description" content="#1 Tie Tester B in 0:58.20. 8 players ranked."');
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

it('renders boss and summary PNGs offline with Geist and monograms', async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const rows = ['zulrah', 'tombs of amascut - expert mode - team size 8', 'vorkath']
    .map(boss => ({ ...card, boss }));
  for (const input of [card, playerSummary(card.displayName, rows)!]) {
    const png = Buffer.from(await renderCard(input));
    expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(png.readUInt32BE(16)).toBe(1200);
    expect(png.readUInt32BE(20)).toBe(630);
  }
  expect(warn).toHaveBeenCalledTimes(5); // Two fonts and three distinct icons.
});
