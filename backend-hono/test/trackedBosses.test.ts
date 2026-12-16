import productionKeys from './fixtures/production-tracked-boss-keys-2026-12-06.json';
import { describe, expect, it } from 'vitest';
import {
  isReasonablePersonalBestTime,
  isRedundantDuplicateKey,
  isTrackedBoss,
  TRACKED_BOSS_KEYS,
  trackedBaseName,
  normalizePbEntries,
} from '../src/lib/trackedBosses.js';

describe('isTrackedBoss', () => {
  it('accepts bosses with an official Jagex personal best', () => {
    expect(isTrackedBoss('zulrah')).toBe(true);
    expect(isTrackedBoss('Vorkath')).toBe(true);
    expect(isTrackedBoss('the whisperer')).toBe(true);
    expect(isTrackedBoss('fractured archive')).toBe(true);
  });

  it('accepts Adventure Log-derived variant labels for tracked activities', () => {
    expect(isTrackedBoss('Theatre of Blood - Fastest Room (3 player)')).toBe(true);
    expect(isTrackedBoss('tombs of amascut expert mode')).toBe(false);
    expect(isTrackedBoss('chambers of xeric challenge mode')).toBe(false);
  });

  it('rejects bosses with no official Jagex personal best', () => {
    expect(isTrackedBoss('dagannoth prime')).toBe(false);
    expect(isTrackedBoss('dagannoth rex')).toBe(false);
    expect(isTrackedBoss('dagannoth supreme')).toBe(false);
    expect(isTrackedBoss('general graardor')).toBe(false);
    expect(isTrackedBoss('cerberus')).toBe(false);
    expect(isTrackedBoss('giant mole')).toBe(false);
    expect(isTrackedBoss('barrows chests')).toBe(false);
  });

  it('rejects made-up/spoofed boss names', () => {
    expect(isTrackedBoss('yomamma')).toBe(false);
  });

  it('distinguishes The Nightmare from Phosani\'s Nightmare, both tracked', () => {
    expect(isTrackedBoss('the nightmare')).toBe(true);
    expect(isTrackedBoss("phosani's nightmare")).toBe(true);
  });

  it('accepts timed Doom of Mokhaiotl delve keys', () => {
    for (const delve of ['1', '2', '3', '4', '5', '6', '7', '8', '8+']) {
      expect(isTrackedBoss(`Doom of Mokhaiotl - Delve ${delve}`)).toBe(true);
    }
  });

  it('keeps unsupported Doom record shapes out of the timed-delves release', () => {
    expect(isTrackedBoss('doom of mokhaiotl')).toBe(false);
    expect(isTrackedBoss('doom of mokhaiotl deepest delve')).toBe(false);
    expect(isTrackedBoss('doom of mokhaiotl - delve 9')).toBe(false);
    expect(isTrackedBoss('doom of mokhaiotl nonsense')).toBe(false);
  });
});

describe('isReasonablePersonalBestTime', () => {
  it('rejects impossible full-Inferno completion times', () => {
    expect(isReasonablePersonalBestTime('inferno', 12)).toBe(false);
    expect(isReasonablePersonalBestTime('Inferno', 59.9)).toBe(false);
    expect(isReasonablePersonalBestTime('inferno', 60)).toBe(true);
    expect(isReasonablePersonalBestTime('inferno', 2384.4)).toBe(true);
  });

  it('rejects impossible Yama times leaked from Doom delve messages', () => {
    expect(isReasonablePersonalBestTime('yama', 45.6)).toBe(false);
    expect(isReasonablePersonalBestTime('Yama', 86.4)).toBe(false);
    expect(isReasonablePersonalBestTime('yama', 93.6)).toBe(false);
    expect(isReasonablePersonalBestTime('yama', 109.9)).toBe(false);
    expect(isReasonablePersonalBestTime('yama', 110)).toBe(true);
    expect(isReasonablePersonalBestTime('yama', 124.2)).toBe(true);
  });

  it('rejects times below the in-game global record (with headroom) for scoreboard bosses', () => {
    const cases: Array<[string, number[], number, number[]]> = [
      // boss, leaked prod values, floor, real values that must still pass
      ['araxxor', [22.2], 36, [39.6, 42]],
      ['vardorvis (awakened)', [31, 49, 54], 88, [97.8, 124.2]],
      ['the whisperer', [29, 60.6, 70], 71, [78.6, 99]],
      ['whisperer (awakened)', [163], 306, [340.8, 411]],
      ['Duke Sucellus (awakened)', [88], 112, [124.8, 170.4]],
    ];
    for (const [boss, leaked, floor, real] of cases) {
      for (const t of leaked) expect(isReasonablePersonalBestTime(boss, t)).toBe(false);
      expect(isReasonablePersonalBestTime(boss, floor - 0.1)).toBe(false);
      expect(isReasonablePersonalBestTime(boss, floor)).toBe(true);
      for (const t of real) expect(isReasonablePersonalBestTime(boss, t)).toBe(true);
    }
    // Floors are per exact key: the normal-mode bosses stay unconstrained.
    expect(isReasonablePersonalBestTime('vardorvis', 49)).toBe(true);
    expect(isReasonablePersonalBestTime('duke sucellus', 14.4)).toBe(true);
  });

  it("rejects impossible Phosani's Nightmare times without constraining The Nightmare", () => {
    expect(isReasonablePersonalBestTime("phosani's nightmare", 60.6)).toBe(false);
    expect(isReasonablePersonalBestTime("Phosani's Nightmare", 179.9)).toBe(false);
    expect(isReasonablePersonalBestTime("phosani's nightmare", 180)).toBe(true);
    expect(isReasonablePersonalBestTime("phosani's nightmare", 246)).toBe(true);
    expect(isReasonablePersonalBestTime('the nightmare - fastest overall (6+ players)', 98.4)).toBe(true);
  });

  it('rejects impossible Maggot King times', () => {
    expect(isReasonablePersonalBestTime('maggot king', 37.8)).toBe(false);
    expect(isReasonablePersonalBestTime('Maggot King', 44.9)).toBe(false);
    expect(isReasonablePersonalBestTime('maggot king', 45)).toBe(true);
    expect(isReasonablePersonalBestTime('maggot king', 54.6)).toBe(true);
  });

  it('keeps ordinary positive PBs unconstrained unless an activity has a floor', () => {
    expect(isReasonablePersonalBestTime('zulrah', 12)).toBe(true);
    expect(isReasonablePersonalBestTime('zulrah', 0)).toBe(false);
    expect(isReasonablePersonalBestTime('zulrah', Number.NaN)).toBe(false);
  });

  it('rejects impossible bare Theatre of Blood completion times without constraining variants', () => {
    expect(isReasonablePersonalBestTime('theatre of blood', 45)).toBe(false);
    expect(isReasonablePersonalBestTime('Theatre of Blood', 299.9)).toBe(false);
    expect(isReasonablePersonalBestTime('theatre of blood', 300)).toBe(true);
    expect(isReasonablePersonalBestTime('theatre of blood - fastest overall (3 player)', 73)).toBe(true);
    expect(isReasonablePersonalBestTime('theatre of blood - fastest room (3 player)', 45)).toBe(true);
  });
});

describe('isRedundantDuplicateKey', () => {
  it('rejects bare "mode" keys with no team-size suffix', () => {
    expect(isRedundantDuplicateKey('theatre of blood hard mode')).toBe(true);
    expect(isRedundantDuplicateKey('Theatre of Blood Entry Mode')).toBe(true);
    expect(isRedundantDuplicateKey('chambers of xeric challenge mode')).toBe(true);
    expect(isRedundantDuplicateKey('tombs of amascut expert mode')).toBe(true);
    expect(isRedundantDuplicateKey('tombs of amascut entry mode')).toBe(true);
  });

  it('accepts the same modes once a team-size suffix is present', () => {
    expect(isRedundantDuplicateKey('theatre of blood hard mode solo')).toBe(false);
    expect(isRedundantDuplicateKey('tombs of amascut expert mode 4 players')).toBe(false);
  });

  it('rejects bare "nightmare <team size>" keys', () => {
    expect(isRedundantDuplicateKey('nightmare solo')).toBe(true);
    expect(isRedundantDuplicateKey('Nightmare 2 Players')).toBe(true);
    expect(isRedundantDuplicateKey('nightmare 6+ players')).toBe(true);
    expect(isRedundantDuplicateKey('nightmare 3-4 players')).toBe(true);
  });

  it('does not reject unrelated tracked bosses', () => {
    expect(isRedundantDuplicateKey('zulrah')).toBe(false);
    expect(isRedundantDuplicateKey('theatre of blood')).toBe(false);
    expect(isRedundantDuplicateKey('chambers of xeric')).toBe(false);
    expect(isRedundantDuplicateKey('the nightmare')).toBe(false);
    expect(isRedundantDuplicateKey("phosani's nightmare")).toBe(false);
  });
});


describe('sync input hardening', () => {
  it.each([
    'nexxx junk', 'leviathan123', 'mimicking', 'zulrah variant 0',
    'theatre of blood hard mode solo', 'chambers of xeric 2 players',
    'tombs of amascut - fastest overall (9 player)',
    'theatre of blood - fastest overall (4 players)', 'nex - fastest room (99 players)',
  ])('rejects junk or unlisted key %s', (boss) => {
    expect(isTrackedBoss(boss)).toBe(false);
  });

  it.each(['The Gauntlet', 'the whisperer (awakened)',
    'The Nightmare - Fastest Overall (6+ players)', "Tzhaar-Ket-Rak's Sixth Challenge"])(
    'accepts legitimate key %s', (boss) => expect(isTrackedBoss(boss)).toBe(true),
  );

  it('preserves all 161 production keys with exactly 237 normalized keys (165 + 72 TFA)', () => {
    expect(TRACKED_BOSS_KEYS.size).toBe(237);
    expect(productionKeys).toHaveLength(161);
    for (const key of productionKeys) expect(isTrackedBoss(key), key).toBe(true);
  });

  it.each([
    ['nex - fastest room (99 players)', 'nex'],
    ['the nightmare - fastest overall (7 players)', 'nightmare'],
    ['nexxx junk', null], ['chambers of xeric 2 players', null],
  ])('finds the tracked base of %s', (key, base) => {
    expect(trackedBaseName(key!)).toBe(base);
  });

  it.each([1e39, 3.5e38, 1e-40, -1, Infinity])('rejects out-of-range PB %s', (value) => {
    expect(isReasonablePersonalBestTime('zulrah', value)).toBe(false);
  });

  it.each([3.4e38, 1.2e-38])('accepts normal float32 PB %s', (value) => {
    expect(isReasonablePersonalBestTime('zulrah', value)).toBe(true);
  });

  it('normalizes mixed entries without coercion and warns only for eligible variants', () => {
    const variant = 'nex - fastest room (99 players)';
    const boundaryKey = 'x'.repeat(128);
    const entries: Array<[string, unknown]> = [
      ['vorkath', true], ['nex', [7]], ['mimic', '0x10'], ['araxxor', '80'],
      ['amoxliatl', null], ['hespori', {}], ['leviathan', 1e39],
      ['x'.repeat(129), 80], ['Vor\u0000kath', 70], [boundaryKey, 80],
      ['Zulrah', 80], [variant, 60], [variant.toUpperCase(), 61], ['nexxx junk', 80],
      ['nex - bad value', true], ['nex - overflow', 1e39],
      ['nex - ' + 'x'.repeat(129), 80], ['nex - nul\u0000', 80],
      ['tombs of amascut expert mode', 80], ['inferno', 12],
    ];
    const result = normalizePbEntries(entries);
    expect([...result.pbsByBoss]).toEqual([['zulrah', 80]]);
    expect(result.untrackedVariants).toEqual([variant]);
    expect(trackedBaseName(boundaryKey)).toBeNull();
    expect(result.untrackedVariants).not.toContain(boundaryKey);
  });
});
