import { describe, expect, it } from 'vitest';
import { normalizePbEntries, sortedUntracked, untrackedHash } from '../../src/lib/trackedBosses.js';

describe('normalizePbEntries untracked set', () => {
  const entries: Array<[string, unknown]> = [
    ['Vorkath', 61.2], ['zulrah', 74], ['Tempoross', 334.2], ['brutus', 5], ['mad angel', 107],
    ['inferno', 12], ['bad', 'x'], ['x'.repeat(129), 10], ['neg', -5], ['zero', 0], ['inf', Infinity],
    ['nul\u0000key', 10],
  ];

  it('returns untracked keys and leaves the other outputs unchanged', () => {
    const result = normalizePbEntries(entries);
    expect(Object.fromEntries(result.untracked)).toEqual({ tempoross: 334.2, brutus: 5, 'mad angel': 107 });
    expect(Object.fromEntries(result.pbsByBoss)).toEqual({ vorkath: 61.2, zulrah: 74 });
    expect(result.belowFloor).toEqual([{ boss: 'inferno', timeSeconds: 12 }]);
  });

  it('keeps the fastest time when keys collapse', () => {
    const { untracked } = normalizePbEntries([['Tempoross', 334.2], ['tempoross', 330]]);
    expect(Object.fromEntries(untracked)).toEqual({ tempoross: 330 });
  });

  it('hashes the sorted set, not its order or insertion', () => {
    const a = new Map([['brutus', 5], ['tempoross', 334.2]]);
    const b = new Map([['tempoross', 334.2], ['brutus', 5]]);
    expect(untrackedHash(a)).toBe(untrackedHash(b));
    expect(untrackedHash(a)).not.toBe(untrackedHash(new Map([['brutus', 5], ['tempoross', 330]])));
    expect(sortedUntracked(b)).toEqual([{ key: 'brutus', timeSeconds: 5 }, { key: 'tempoross', timeSeconds: 334.2 }]);
  });
});
