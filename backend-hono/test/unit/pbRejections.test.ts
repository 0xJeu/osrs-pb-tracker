import { describe, expect, it } from 'vitest';
import { normalizePbEntries } from '../../src/lib/trackedBosses.js';

// parsePluginSkipped imports the DB client, so it is covered in test/pb-rejections.test.ts.
describe('PB rejection parsing', () => {
  it('reports valid times under a boss floor, not junk values', () => {
    const { pbsByBoss, belowFloor } = normalizePbEntries([
      ['Yama', 28.8], ['Zulrah', 80], ['Yama ', Number.NaN], ["Phosani's Nightmare", 47.4], ['Vorkath', 1],
    ]);
    expect([...pbsByBoss]).toEqual([['zulrah', 80], ['vorkath', 1]]);
    expect(belowFloor).toEqual([
      { boss: 'yama', timeSeconds: 28.8 },
      { boss: "phosani's nightmare", timeSeconds: 47.4 },
    ]);
  });
});
