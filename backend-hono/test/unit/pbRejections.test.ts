import { describe, expect, it, vi } from 'vitest';

vi.mock('../../src/db/client.js', () => ({ db: {} }));

const { parsePluginSkipped } = await import('../../src/lib/pbRejections.js');
const { normalizePbEntries } = await import('../../src/lib/trackedBosses.js');

describe('PB rejection parsing', () => {
  it('keeps tracked plugin skips with known reasons only', () => {
    expect(parsePluginSkipped([
      { boss: ' Yama ', seconds: 28.8, reason: 'phase_leak' },
      { boss: 'Yama', seconds: 28.8, reason: 'made_up' },
      { boss: 'Cerberus', seconds: 10, reason: 'phase_leak' },
      { boss: 'Yama', seconds: Number.NaN, reason: 'phase_leak' },
      { boss: 'Yama', seconds: -1, reason: 'below_floor' },
      null,
    ])).toEqual([{ boss: 'yama', timeSeconds: 28.8, reason: 'phase_leak', source: 'plugin' }]);
    expect(parsePluginSkipped('nope')).toEqual([]);
    expect(parsePluginSkipped(Array.from({ length: 40 }, () => ({ boss: 'Yama', seconds: 1, reason: 'phase_leak' })))).toHaveLength(25);
  });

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
