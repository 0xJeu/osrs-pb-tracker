import { describe, expect, it } from 'vitest';
import {
  isReasonablePersonalBestTime,
  isRedundantDuplicateKey,
  isTrackedBoss,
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
    expect(isTrackedBoss('tombs of amascut expert mode')).toBe(true);
    expect(isTrackedBoss('chambers of xeric challenge mode')).toBe(true);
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
    expect(isReasonablePersonalBestTime('yama', 89.9)).toBe(false);
    expect(isReasonablePersonalBestTime('yama', 90)).toBe(true);
    expect(isReasonablePersonalBestTime('yama', 124.2)).toBe(true);
  });

  it("rejects impossible Phosani's Nightmare times without constraining The Nightmare", () => {
    expect(isReasonablePersonalBestTime("phosani's nightmare", 60.6)).toBe(false);
    expect(isReasonablePersonalBestTime("Phosani's Nightmare", 179.9)).toBe(false);
    expect(isReasonablePersonalBestTime("phosani's nightmare", 180)).toBe(true);
    expect(isReasonablePersonalBestTime("phosani's nightmare", 246)).toBe(true);
    expect(isReasonablePersonalBestTime('the nightmare - fastest overall (6+ players)', 98.4)).toBe(true);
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
