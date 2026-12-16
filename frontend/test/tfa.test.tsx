import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RaidVariantPicker } from '../src/components/RaidVariantPicker';
import { isTrackedBoss } from '../src/lib/trackedBosses';
import { isTrackedBoss as backendIsTrackedBoss } from '../../backend-hono/src/lib/trackedBosses';
import { bossSearchAliasTarget as backendAlias } from '../../backend-hono/src/lib/bossAliases';
import { bossSearchAlias, matchesBossSearch } from '../src/lib/bossAliases';
import { categorize, getRaidBases, getRaidModes, groupedBaseForKey, groupPlayerRaidPbs, groupVariantsByKind, isGroupedVariant } from '../src/lib/bossGroups';
import { bossIconFile, resolveBossSlug } from '../src/lib/bossIcons';
import { bossBannerUrl } from '../src/lib/bossBanners';

const base = 'fractured archive';
const encounters = ['', 'Archive Guardian', 'Ezekiel', 'Bork and the Smorks', 'Moia', 'Dreadnoth the Jellied', "The Dagon'hai", 'Xarth', 'Ocellus'];
const size_ = (size: number) => (size === 1 ? 'solo' : `${size} players`);
const key = (encounter: string, size: number) => `Fractured Archive - ${encounter ? `${encounter} - ` : ''}Fastest Overall (${size_(size)})`;
const keys = encounters.flatMap((encounter) => Array.from({ length: 8 }, (_, i) => key(encounter, i + 1)));

afterEach(cleanup);

describe('TFA grouping and contract', () => {
  it('accepts exactly the same canonical keys as the backend', () => {
    for (const boss of keys) {
      expect(isTrackedBoss(boss)).toBe(true);
      expect(isTrackedBoss(boss)).toBe(backendIsTrackedBoss(boss));
      expect(categorize(boss)).toBe('Raids');
      expect(groupedBaseForKey(boss)).toBe(base);
      expect(groupedBaseForKey(`The ${boss}`)).toBe(base);
    }
    for (const boss of ['tfa', key('Unknown', 1), key('', 0), key('', 9), key('', 10), key('Ocellus', 99), key('', 1).replace('(solo)', '(8+ players)'), key('', 1).replace('(solo)', '(1 player)'), key('', 1).replace('(solo)', '(2 player)'), key('', 1).replace(' - ', ' - Global - '), key('', 1).replace(' - ', ' - Practice - '), key('', 1).replace('Fastest Overall', 'Fastest Room')]) {
      expect(isTrackedBoss(boss), boss).toBe(false);
      expect(isTrackedBoss(boss)).toBe(backendIsTrackedBoss(boss));
      expect(isGroupedVariant(boss)).toBe(false);
    }
    for (const scope of ['Global', 'Global Today', 'World Today', 'Daily', 'Practice']) {
      const boss = key('Ocellus', 8).replace(' - ', ` - ${scope} - `);
      expect(isTrackedBoss(boss)).toBe(false);
      expect(backendIsTrackedBoss(boss)).toBe(false);
      expect(isGroupedVariant(boss)).toBe(false);
      expect(categorize(boss)).not.toBe('Raids');
    }
  });

  it('collapses to one raid with overall/encounter selectors and ordered team sizes', () => {
    expect(getRaidBases(keys)).toEqual([{ base, label: 'Fractured Archive' }]);
    const modes = getRaidModes([...keys].reverse(), base);
    expect(modes).toHaveLength(9);
    expect(modes[0].modeLabel).toBe('Overall');
    expect(modes.map((m) => m.modeLabel)).not.toContain('Normal');
    for (const mode of modes) {
      expect(mode.variants).toHaveLength(8);
      const kinds = groupVariantsByKind(mode.variants);
      expect(kinds.map((k) => k.kind)).toEqual(['Overall']);
      expect(kinds[0].variants.map((v) => v.sizeLabel)).toEqual(['Solo', 'Duo', 'Trio', '4-Man', '5-Man', '6-Man', '7-Man', '8-Man']);
    }
  });

  it('keeps encounter PBs out of the raid completion summary', () => {
    const { groups, flat } = groupPlayerRaidPbs([
      { boss: key('', 1), timeSeconds: 1000, rank: 2, updatedAt: '2026-12-13' },
      { boss: key('Ocellus', 1), timeSeconds: 10, rank: 1, updatedAt: '2026-12-13' },
    ]);
    expect(flat).toEqual([]);
    expect(groups).toHaveLength(2);
    expect(groups.find((g) => g.heading === 'Fractured Archive')?.summary.key).toBe(key('', 1));
  });

  it('preserves upstream search aliases and the bundled raid icon', () => {
    expect(bossSearchAlias(' TFA ')?.base).toBe(base);
    expect(backendAlias('TFA')).toBe(bossSearchAlias('TFA')?.target);
    for (const boss of keys) {
      expect(matchesBossSearch(boss, 'tfa')).toBe(true);
      expect(resolveBossSlug(boss)).toBe('fractured_archive');
      expect(bossIconFile(boss)).toBe('/boss-icons/fractured_archive.png');
      expect(bossBannerUrl(boss)).toBeUndefined();
    }
    expect(resolveBossSlug('tfa')).toBe('fractured_archive');
  });

  it('reuses the current picker and preserves team size when changing encounters', () => {
    const onSelect = vi.fn();
    render(<RaidVariantPicker base={base} bosses={keys} selected={key('', 3)} onSelect={onSelect} />);
    expect(screen.getByRole('button', { name: 'Overall' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Normal' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Archive Guardian' }));
    expect(onSelect).toHaveBeenLastCalledWith(key('Archive Guardian', 3));
    fireEvent.click(screen.getByRole('button', { name: '8-Man' }));
    expect(onSelect).toHaveBeenLastCalledWith(key('Archive Guardian', 8));
  });

  it('keeps legacy overall and new personal records in the same raid', () => {
    for (const legacy of [base, 'The Fractured Archive']) {
      expect(isTrackedBoss(legacy)).toBe(true);
      expect(backendIsTrackedBoss(legacy)).toBe(true);
      expect(categorize(legacy)).toBe('Raids');
      expect(groupedBaseForKey(legacy)).toBe(base);
      expect(getRaidBases([legacy, ...keys])).toEqual([{ base, label: 'Fractured Archive' }]);
      const modes = getRaidModes([legacy, ...keys], base);
      expect(modes).toHaveLength(9);
      expect(modes[0].variants).toHaveLength(9);
      expect(modes[0].variants).toContainEqual({ key: legacy, label: 'Overall' });
    }
    const prefixed = `The ${key('Ocellus', 8)}`;
    expect(isTrackedBoss(prefixed)).toBe(true);
    expect(groupedBaseForKey(prefixed)).toBe(base);
    expect(getRaidBases([prefixed, ...keys])).toHaveLength(1);
  });

  it('falls back to an available team size for sparse encounter data', () => {
    const onSelect = vi.fn();
    render(<RaidVariantPicker base={base} bosses={[base, key('', 3), key('Ocellus', 8)]} selected={key('', 3)} onSelect={onSelect} />);
    fireEvent.click(screen.getByRole('button', { name: 'Ocellus' }));
    expect(onSelect).toHaveBeenLastCalledWith(key('Ocellus', 8));
    expect(screen.getByRole('button', { name: '8-Man' })).toBeInTheDocument();
  });
});
