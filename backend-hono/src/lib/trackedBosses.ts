/**
 * Bosses/activities Jagex actually tracks an official personal best time for,
 * per the OSRS Wiki's Combat Achievements/Bosses page
 * (https://oldschool.runescape.wiki/w/Combat_Achievements/Bosses), which
 * documents the same server-tracked data that also powers the in-game
 * Combat Achievements UI.
 *
 * Many other bosses (GWD, Dagannoth Kings, Cerberus, Kraken, King Black
 * Dragon, etc.) have no official Jagex personal best at all - any
 * "personalbest" RSProfile key RuneLite reports for them is a client-side
 * artifact, not something Jagex validates, and can also be spoofed via chat
 * command abuse. This list is the sync route's allowlist so those never
 * land in the database.
 *
 * Matching is prefix-based (after normalizing away a leading "the " and
 * lowercasing) rather than exact-string, because the plugin sends both raw
 * RSProfile keys ("zulrah") and Adventure Log-derived variant labels
 * ("Theatre of Blood - Fastest Room (3 player)").
 */
const TRACKED_BOSS_PREFIXES = [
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
  'tzhaar-ket-rak',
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

const TIMED_DOOM_DELVE_PATTERN = /^doom of mokhaiotl - delve (?:[1-8]|8\+)$/;

function normalize(boss: string): string {
  const lower = boss.trim().toLowerCase();
  return lower.startsWith('the ') ? lower.slice(4) : lower;
}

export function isTrackedBoss(boss: string): boolean {
  const normalized = normalize(boss);
  return TIMED_DOOM_DELVE_PATTERN.test(normalized)
    || TRACKED_BOSS_PREFIXES.some((prefix) => normalized.startsWith(prefix));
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
 * Yama's claimed world record is about 2:04. Values of 45.6s, 84.6s and 86.4s
 * reached the leaderboard because RuneLite's Chat Commands plugin holds an
 * unpaired "duration: ... personal best" time (Doom of Mokhaiotl delve lines
 * match its pattern but Doom sends no kill-count message) and assigns it to
 * the next boss killed. 90s leaves ~27% headroom under the record.
 *
 * Phosani's Nightmare: the same leak produced 60.6s and 61.2s rows, each
 * exactly equal to that player's Doom delve PB. The fastest real time on
 * the board is 246s, so 180s leaves ample headroom. Group "The Nightmare"
 * variants stay unconstrained.
 */
const MIN_REASONABLE_SECONDS_BY_BOSS = new Map<string, number>([
  ['inferno', 60],
  ['theatre of blood', 300],
  ['yama', 90],
  ["phosani's nightmare", 180],
]);

export function isReasonablePersonalBestTime(boss: string, timeSeconds: number): boolean {
  if (!Number.isFinite(timeSeconds) || timeSeconds <= 0) {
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
