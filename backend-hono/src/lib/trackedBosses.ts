import { createHash } from 'node:crypto';

/**
 * Matching is exact, by owner decision. The set comes from the plugin's key
 * builders and the production key list of 2026-12-06. Dropped variants of
 * tracked bosses are logged; a new legitimate variant needs an entry here.
 */
const BASE_BOSS_KEYS = [
  'alchemical hydra',
  'amoxliatl',
  'araxxor',
  'chambers of xeric',
  'corrupted gauntlet',
  'gauntlet',
  'duke sucellus',
  'fortis colosseum',
  'fractured archive',
  'sol heredit',
  'grotesque guardians',
  'hespori',
  'hueycoatl',
  'leviathan',
  'maggot king',
  'mimic',
  'nex',
  "phosani's nightmare",
  'nightmare',
  'phantom muspah',
  'royal titans',
  'shellbane gryphon',
  'theatre of blood',
  'tzhaar fight cave',
  'fight caves',
  'tztok-jad',
  'tzkal-zuk',
  'inferno',
  'vardorvis',
  'vorkath',
  'whisperer',
  'yama',
  'zulrah',
  'tombs of amascut',
];

const trackedBossKeys = new Set(BASE_BOSS_KEYS);

for (const ordinal of ['first', 'second', 'third', 'fourth', 'fifth', 'sixth']) {
  trackedBossKeys.add(`tzhaar-ket-rak's ${ordinal} challenge`);
}
for (const boss of ['duke sucellus', 'leviathan', 'vardorvis', 'whisperer']) {
  trackedBossKeys.add(`${boss} (awakened)`);
}
for (const delve of ['1', '2', '3', '4', '5', '6', '7', '8', '8+']) {
  trackedBossKeys.add(`doom of mokhaiotl - delve ${delve}`);
}
for (const mode of ['', 'challenge mode - ']) {
  for (const team of ['solo', ...Array.from({ length: 9 }, (_, i) => `${i + 2} players`), '11-15 players', '16-23 players', '24+ players']) {
    trackedBossKeys.add(`chambers of xeric - ${mode}fastest overall (${team})`);
  }
}
for (const mode of ['', 'entry', 'hard']) {
  for (const record of ['overall', 'room']) {
    for (let size = 1; size <= 5; size++) {
      const prefix = mode ? `${mode} - ` : '';
      const suffix = mode ? ` ${mode} mode` : '';
      trackedBossKeys.add(`theatre of blood - ${prefix}fastest ${record} (${size} player${suffix})`);
    }
  }
}
trackedBossKeys.add('theatre of blood - fastest room (former)');
trackedBossKeys.add('theatre of blood - fastest wave (former)');
for (const mode of ['', 'entry - ', 'expert - ']) {
  for (const record of ['overall', 'room']) {
    for (const team of ['solo', ...Array.from({ length: 7 }, (_, i) => `${i + 2} player`)]) {
      trackedBossKeys.add(`tombs of amascut - ${mode}fastest ${record} (${team})`);
    }
  }
}
for (const team of ['solo', '2 players', '3 players', '4 players', '5 players', '6+ players']) {
  trackedBossKeys.add(`nightmare - fastest overall (${team})`);
}

// Personal scoreboard completion records (Overall + 8 encounters x 1-8 players).
// Keep in step with the frontend TFA_PERSONAL_BEST_PATTERN.
for (const encounter of ['', 'archive guardian', 'ezekiel', 'bork and the smorks', 'moia', 'dreadnoth the jellied', "the dagon'hai", 'xarth', 'ocellus']) {
  for (let size = 1; size <= 8; size++) {
    trackedBossKeys.add(`fractured archive - ${encounter ? `${encounter} - ` : ''}fastest overall (${size === 1 ? 'solo' : `${size} players`})`);
  }
}

export const TRACKED_BOSS_KEYS: ReadonlySet<string> = trackedBossKeys;
const MIN_NORMAL_FLOAT32 = 1.1754943508222875e-38;
const MAX_FLOAT32 = 3.4028234663852886e38;
const MAX_BOSS_KEY_LENGTH = 128;

function normalize(boss: string): string {
  const lower = boss.trim().toLowerCase();
  return lower.startsWith('the ') ? lower.slice(4) : lower;
}

export function isTrackedBoss(boss: string): boolean {
  return TRACKED_BOSS_KEYS.has(normalize(boss));
}

/**
 * Extremely conservative activity-specific floors for values that cannot
 * represent a full completion. These are not competitive-record thresholds:
 * they only reject physically impossible outliers while leaving ample room
 * for future strategies and game updates. Add a floor only when the activity
 * structure makes it unambiguous.
 *
 * Inferno has 69 waves, so a full completion under one minute cannot be the
 * official run time. A historical 12-second value polluted the leaderboard
 * and could never be displaced because PB updates only accept faster times.
 *
 * Theatre of Blood has six fixed encounters. Two historical values (45s and
 * 73s) polluted the bare full-completion leaderboard and could never be
 * displaced by a legitimate run. The 300-second floor applies only to the
 * bare full-completion key; room and labelled variant records remain
 * unconstrained because they represent different measurements.
 *
 * Yama: values of 45.6s, 84.6s and 86.4s reached the leaderboard because
 * RuneLite's Chat Commands plugin holds an unpaired "duration: ... personal
 * best" time (Doom of Mokhaiotl delve lines match its pattern but Doom sends
 * no kill-count message) and assigns it to the next boss killed. The in-game
 * global fastest victory is 2:03.00 (OSRS Wiki "Imp (Yama)", as of
 * 1 Dec 2026), which also rules out a 93.6s row the old 90s floor let through.
 *
 * Phosani's Nightmare: the same leak produced 60.6s and 61.2s rows, each
 * exactly equal to that player's Doom delve PB. The fastest real time on
 * the board is 246s, so 180s leaves ample headroom. Group "The Nightmare"
 * variants stay unconstrained.
 *
 * Maggot King: a 37.8s row (median ~92s; the grandmaster speed task
 * targets a sub-1:48 average) exactly equals the same player's Vardorvis PB,
 * the same unpaired-PB leak from a different source boss. The next fastest
 * board times are ~55-60s, so 45s leaves ample headroom.
 *
 * Record-based floors (Dec 2026 audit). Each boss below has an in-game
 * scoreboard whose global best time covers every player, so a lower value
 * cannot be a real kill. Floors sit ~10% under that record (OSRS Wiki
 * scoreboard pages, as of 1 Dec 2026) to leave room for new records. The
 * rejected rows were each traced to the same unpaired-PB leak: they equal
 * another of the player's PBs (Doom delve, Amoxliatl, Vardorvis, Vorkath,
 * Phantom Muspah) or were written in the same session as such a row.
 *   Araxxor                 record 0:39.60 -> 36s   (22.2s row = Doom delve 2)
 *   Vardorvis (awakened)    record 1:37.80 -> 88s   (31s, 49s, 54s rows)
 *   Whisperer               record 1:18.60 -> 71s   (29s, 60.6s, 70s rows)
 *   Whisperer (awakened)    record 5:40.80 -> 306s  (163s row)
 *   Duke Sucellus (awakened) record 2:04.80 -> 112s (88s row)
 *   Yama                    record 2:03.00 -> 110s  (see above)
 * Phosani's Nightmare's record is 3:24.00, so the 180s floor above already fits.
 */
const MIN_REASONABLE_SECONDS_BY_BOSS = new Map<string, number>([
  ['inferno', 60],
  ['theatre of blood', 300],
  ['yama', 110],
  ["phosani's nightmare", 180],
  ['maggot king', 45],
  ['araxxor', 36],
  ['vardorvis (awakened)', 88],
  ['whisperer', 71],
  ['whisperer (awakened)', 306],
  ['duke sucellus (awakened)', 112],
]);

export function isReasonablePersonalBestTime(boss: string, timeSeconds: number): boolean {
  if (!Number.isFinite(timeSeconds) || timeSeconds < MIN_NORMAL_FLOAT32 || timeSeconds > MAX_FLOAT32) {
    return false;
  }
  const minimum = MIN_REASONABLE_SECONDS_BY_BOSS.get(normalize(boss));
  return minimum === undefined || timeSeconds >= minimum;
}

/**
 * RuneLite exposes a bare "mode" personalbest key for these raid modes
 * (e.g. "theatre of blood hard mode") with no team-size suffix, representing
 * an ambiguous "best across any team size" value. The plugin's own
 * looksLikeRaidVariant() is meant to filter these client-side so the
 * Adventure Log parser's properly-labelled version (e.g. "theatre of blood -
 * hard - fastest room (5 player hard mode)") is used instead, but its regexes
 * only catch the suffixed forms ("... hard mode solo"), not the bare ones -
 * so an unpatched/older plugin install can still send them. Reject them here
 * too so they don't land as a duplicate row with a falsely "fresh" Recorded
 * timestamp.
 */
const REDUNDANT_BARE_MODE_KEYS = new Set([
  'theatre of blood hard mode',
  'theatre of blood entry mode',
  'chambers of xeric challenge mode',
  'tombs of amascut expert mode',
  'tombs of amascut entry mode',
]);

/**
 * Mirrors the plugin's looksLikeRaidVariant() "nightmare solo" / "nightmare
 * 2 players" / "nightmare 6+ players" pattern. Unlike the bare mode keys
 * above, this one's regex does require the team-size suffix, so it should
 * already be gated client-side - but real production data showed it landing
 * anyway (e.g. an older/unpatched plugin install), duplicating the Adventure
 * Log-labeled "the nightmare - fastest overall (6+ players)" row. Rejected
 * here too as defense in depth, regardless of plugin version.
 */
const NIGHTMARE_TEAM_SIZE_PATTERN = /^nightmare (solo|\d+ players|\d\+ players|\d+-\d+ players)$/;

export function isRedundantDuplicateKey(boss: string): boolean {
  const normalized = normalize(boss);
  return REDUNDANT_BARE_MODE_KEYS.has(normalized) || NIGHTMARE_TEAM_SIZE_PATTERN.test(normalized);
}


export function trackedBaseName(boss: string): string | null {
  const base = normalize(boss).split(/ - | \(/, 1)[0];
  return TRACKED_BOSS_KEYS.has(base) ? base : null;
}

export function normalizePbEntries(entries: Array<[string, unknown]>) {
  const pbsByBoss = new Map<string, number>();
  const untrackedVariants = new Set<string>();
  const untracked = new Map<string, number>();
  const belowFloor: Array<{ boss: string; timeSeconds: number }> = [];
  for (const [rawBoss, timeSeconds] of entries) {
    if (rawBoss.length > MAX_BOSS_KEY_LENGTH || rawBoss.includes('\u0000')) {
      continue;
    }
    const boss = rawBoss.trim().toLowerCase();
    if (!boss || typeof timeSeconds !== 'number' || !isReasonablePersonalBestTime(boss, timeSeconds)) {
      // Kept for diagnostics: a valid number under a boss floor usually means
      // a new RuneLite chat-parsing leak worth looking into.
      const floor = MIN_REASONABLE_SECONDS_BY_BOSS.get(normalize(boss));
      if (floor !== undefined && typeof timeSeconds === 'number' && timeSeconds > 0 && timeSeconds < floor) {
        belowFloor.push({ boss, timeSeconds });
      }
      continue;
    }
    if (!isTrackedBoss(boss)) {
      const pending = untracked.get(boss);
      if (pending === undefined || timeSeconds < pending) untracked.set(boss, timeSeconds);
    }
    if (isRedundantDuplicateKey(boss)) {
      continue;
    }
    if (!isTrackedBoss(boss)) {
      if (trackedBaseName(boss) !== null) untrackedVariants.add(boss);
      continue;
    }

    // Different raw keys can normalize to the same boss. Keep the fastest so
    // one batched INSERT never attempts to affect the same conflict row twice.
    const pendingTime = pbsByBoss.get(boss);
    if (pendingTime === undefined || timeSeconds < pendingTime) {
      pbsByBoss.set(boss, timeSeconds);
    }
  }
  return { pbsByBoss, untrackedVariants: [...untrackedVariants], belowFloor, untracked };
}

// Sorted by key (code units) so the hash and the webhook payload are stable.
export function sortedUntracked(untracked: Map<string, number>) {
  return [...untracked].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([key, timeSeconds]) => ({ key, timeSeconds }));
}

export function untrackedHash(untracked: Map<string, number>) {
  return createHash('sha256').update(JSON.stringify(sortedUntracked(untracked))).digest('hex');
}
