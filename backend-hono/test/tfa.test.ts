import { describe, expect, it } from 'vitest';
import { isTrackedBoss } from '../src/lib/trackedBosses';
import { bossSearchAliasTarget } from '../src/lib/bossAliases';

const encounters = ['', 'Archive Guardian', 'Ezekiel', 'Bork and the Smorks', 'Moia', 'Dreadnoth the Jellied', "The Dagon'hai", 'Xarth', 'Ocellus'];
const size_ = (size: number) => (size === 1 ? 'solo' : `${size} players`);
const key = (encounter: string, size: number) => `Fractured Archive - ${encounter ? `${encounter} - ` : ''}Fastest Overall (${size_(size)})`;

describe('TFA personal scoreboard contract (pure; no database)', () => {
  it('accepts all 72 canonical completion keys, case-insensitively', () => {
    for (const encounter of encounters) {
      for (let size = 1; size <= 8; size++) {
        expect(isTrackedBoss(key(encounter, size))).toBe(true);
        expect(isTrackedBoss(` ${key(encounter, size).toLowerCase()} `)).toBe(true);
      }
    }
  });

  it('rejects unknown, invalid-size, global, practice, mode and room keys', () => {
    const valid = key('', 1);
    const invalid = [
      'Fractured Archive - Archive Guardian',
      key('Unknown', 1), key('', 0), key('', 9), key('', 10), key('', 80),
      key('Ocellus', 9), valid.replace('(solo)', '(8+ players)'), valid.replace('(solo)', '(1 player)'),
      valid.replace('(solo)', '(1 players)'), valid.replace('(solo)', '(02 players)'),
      valid.replace('(solo)', '(2 player)'), valid.replace('(solo)', '(9 players)'),
      valid.replace('Fastest Overall', 'Global'), valid.replace('Fastest Overall', 'Fastest Room'),
      valid.replace(' - ', ' - Practice - '), valid.replace(' - ', ' - Global - '),
      valid.replace(' - ', ' - Hard - '), `${valid} - Global`, `${valid} - Practice`,
      valid.replace('Fastest Overall', 'Personal'),
      valid.replace(' - ', ' - Global Today - '), valid.replace(' - ', ' - World Today - '),
      valid.replace(' - ', ' - Daily - '), `${valid} - Daily`,
      'fractured archives', 'fractured archive practice',
    ];
    for (const boss of invalid) expect(isTrackedBoss(boss), boss).toBe(false);
  });

  it('preserves legacy bare overall records and leading-The compatibility', () => {
    expect(isTrackedBoss('fractured archive')).toBe(true);
    expect(isTrackedBoss('The Fractured Archive')).toBe(true);
    expect(isTrackedBoss('The ' + key('Ocellus', 8))).toBe(true);
  });

  it('resolves tfa as a search alias, not a sync key', () => {
    expect(bossSearchAliasTarget(' TFA ')).toBe('fractured archive');
    expect(isTrackedBoss('tfa')).toBe(false);
  });
});
