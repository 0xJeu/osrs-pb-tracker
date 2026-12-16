import { titleCase } from './format';
import { TFA_PERSONAL_BEST_PATTERN } from './trackedBosses';

export type Category = 'Raids' | 'Slayer Monsters' | 'Minigames & Challenges' | 'Bosses' | 'Other';

const CATEGORY_ORDER: Category[] = ['Raids', 'Bosses', 'Slayer Monsters', 'Minigames & Challenges', 'Other'];

const RAID_PREFIXES = ['chambers of xeric', 'theatre of blood', 'tombs of amascut', 'fractured archive'];

// Non-raid bosses that still get synced with multiple team-size variants
// (The Nightmare scales 1-6+ players) and so benefit from the same
// "collapse to one row, then pick a variant" treatment as raids, even though
// they stay in their normal category (Bosses) rather than becoming a Raid.
const GROUPED_BOSS_PREFIXES = [...RAID_PREFIXES, 'the nightmare'];

const TZHAAR_CHALLENGE_BASE = "tzhaar-ket-rak's challenges";
const TZHAAR_CHALLENGE_HEADING = "TzHaar-Ket-Rak's Challenges";
const TZHAAR_CHALLENGE_NUMBERS: Record<string, number> = {
  first: 1,
  second: 2,
  third: 3,
  fourth: 4,
  fifth: 5,
  sixth: 6,
};

function tzhaarChallengeNumber(key: string): number | undefined {
  const match = normalize(key).match(/^tzhaar-ket-rak's (first|second|third|fourth|fifth|sixth) challenge$/);
  return match ? TZHAAR_CHALLENGE_NUMBERS[match[1]] : undefined;
}

// The wiki's "Slayer bosses" set (Kraken, Cerberus, Abyssal Sire,
// Thermonuclear Smoke Devil, Alchemical Hydra, Grotesque Guardians, Araxxor,
// Shellbane Gryphon) are gated behind an active matching Slayer task. Skotizo
// and Kalphite Queen aren't task-gated but are commonly killed as Slayer
// task substitutes, so they're grouped here too per the handoff spec.
const SLAYER_MONSTERS = [
  'kraken',
  'cerberus',
  'thermonuclear smoke devil',
  'alchemical hydra',
  'abyssal sire',
  'grotesque guardians',
  'araxxor',
  'shellbane gryphon',
  'skotizo',
  'kalphite queen',
];

const MINIGAMES = [
  'tempoross',
  'wintertodt',
  'barbarian assault',
  'guardians of the rift',
  'gauntlet',
  'corrupted gauntlet',
  'inferno',
  'tzhaar fight cave',
  'fortis colosseum',
  'hallowed sepulchre',
  'shayzien basic agility course',
];

// Curated so common OSRS bosses land in "Bosses" instead of the "Other"
// catch-all; anything not recognized here still shows up under "Other"
// rather than disappearing. Entries are stored already normalized (no
// leading "the "), since matchesCurated() compares against normalized keys.
const KNOWN_BOSSES = [
  'nex',
  'zulrah',
  'vorkath',
  'sarachnis',
  'vardorvis',
  'duke sucellus',
  'leviathan',
  'whisperer',
  'general graardor',
  "kree'arra",
  'commander zilyana',
  "k'ril tsutsaroth",
  'callisto',
  'artio',
  'venenatis',
  'spindel',
  "vet'ion",
  "calvar'ion",
  'chaos elemental',
  'chaos fanatic',
  'crazy archaeologist',
  'deranged archaeologist',
  'king black dragon',
  'giant mole',
  'zalcano',
  'obor',
  'bryophyta',
  'dagannoth rex',
  'dagannoth prime',
  'dagannoth supreme',
  'corporeal beast',
  'nightmare',
  "phosani's nightmare",
  'scorpia',
  'tztok-jad',
  'amoxliatl',
  'brutus',
  'fragment of seren',
  'galvek',
  'hespori',
  'maggot king',
  'mimic',
  'phantom muspah',
  'royal titans',
  'scurrius',
  'shellbane gryphon',
  'hueycoatl',
  'yama',
];

const TIMED_DOOM_DELVE_PATTERN = /^doom of mokhaiotl - delve (?:[1-8]|8\+)$/;

// Entry < Normal < Hard/Challenge Mode/Expert, matching each raid's real
// in-game difficulty progression (the "hardest tier" name differs per raid -
// Hard for ToB, Challenge Mode for CoX, Expert for ToA - so they all share
// the same rank; no raid has more than one of them at once).
const MODE_PRIORITY: Record<string, number> = {
  entry: 1,
  '': 2,
  hard: 3,
  'challenge mode': 3,
  expert: 3,
};

function normalize(key: string): string {
  return key.trim().toLowerCase().replace(/^the /, '');
}

function matchesCurated(key: string, curated: string[]): boolean {
  const n = normalize(key);
  return curated.some((name) => n === name || n.startsWith(`${name} (`) || n.startsWith(`${name} -`));
}

function isRaid(key: string): boolean {
  const tfa = normalize(key);
  if (tfa.startsWith('fractured archive')) {
    return tfa === 'fractured archive' || TFA_PERSONAL_BEST_PATTERN.test(tfa);
  }
  const lower = key.trim().toLowerCase();
  // A few synced keys arrive as one run-on phrase instead of using " - " to
  // separate the raid name from a mode suffix (e.g. "theatre of blood entry
  // mode", "tombs of amascut expert mode" - seen from an older/alternate sync
  // path). Matching on a plain trailing space, not just " -", still
  // recognizes these as belonging to the raid rather than falling through to
  // "Other" - see categorize() below.
  return RAID_PREFIXES.some((p) => lower === p || lower.startsWith(`${p} -`) || lower.startsWith(`${p} `));
}

// A plugin bug (since fixed) synced Chambers of Xeric's largest team-size
// bucket as one run-on phrase instead of the usual " - "-delimited form -
// "chambers of xeric 24+ players" / "chambers of xeric challenge mode 24+
// players" instead of "chambers of xeric - fastest overall (24+ players)".
// Unlike the genuinely ambiguous run-on phrases below (no team size at all,
// so there's no reliable way to tell mode from label), a trailing team-size
// phrase here is unambiguous, so these are still worth folding into the
// right raid+mode heading - otherwise they permanently show up as their own
// disconnected entries regardless of whether the backend's already-synced
// bad keys ever get cleaned up.
const COX_RUN_ON_PATTERN = /^chambers of xeric(?: (challenge mode))? (solo|\d+\+?\s*players?)$/;

function parseCoxRunOnVariant(key: string): RaidVariant | null {
  const match = key.trim().toLowerCase().match(COX_RUN_ON_PATTERN);
  if (!match) return null;
  const mode = match[1] ?? '';
  const base = 'chambers of xeric';
  const heading = mode ? `${titleCase(base)} - ${titleCase(mode)}` : titleCase(base);
  // These are always the 24+-player Fastest Overall bucket (see comment
  // above) - spelling the subLabel out in full, rather than just the size
  // ("24+ Players"), is what lets variantKind() below recognize them as
  // Overall instead of falling through to the Other catch-all.
  return { key, base, mode, heading, subLabel: `Fastest Overall (${titleCase(match[2])})` };
}

// DT2 bosses that can be fought in a harder "Awakened" form - synced as a
// separate boss key ("duke sucellus (awakened)") rather than a " - "-
// delimited mode/size variant. Collapsed into one entry with a Normal/
// Awakened toggle instead of two disconnected boss rows, same treatment as
// the plugin's side panel.
const AWAKENABLE_BOSSES = ['duke sucellus', 'leviathan', 'whisperer', 'vardorvis'];
const AWAKENED_PATTERN = /^(duke sucellus|leviathan|whisperer|vardorvis) \(awakened\)$/;

function parseAwakenedVariant(key: string): RaidVariant | null {
  const lower = key.trim().toLowerCase();
  const awakenedMatch = lower.match(AWAKENED_PATTERN);
  if (awakenedMatch) {
    const base = awakenedMatch[1];
    return { key, base, mode: '', heading: titleCase(base), subLabel: 'Awakened' };
  }
  if (AWAKENABLE_BOSSES.includes(lower)) {
    return { key, base: lower, mode: '', heading: titleCase(lower), subLabel: 'Normal' };
  }
  return null;
}

// Doom of Mokhaiotl's timed delve tiers ("doom of mokhaiotl - delve 1" ...
// "delve 8", "delve 8+") collapse into one entry with a per-delve picker.
// Only the exact tracked tier shapes are grouped, so an unsupported key like
// the bare "doom of mokhaiotl" stays a visible flat item instead of being
// folded into the picker as a bogus tier.
const DOOM_BASE = 'doom of mokhaiotl';

function parseDoomDelveVariant(key: string): RaidVariant | null {
  const lower = key.trim().toLowerCase();
  if (!TIMED_DOOM_DELVE_PATTERN.test(lower)) return null;
  const tier = lower.slice(`${DOOM_BASE} - delve `.length);
  return { key, base: DOOM_BASE, mode: '', heading: titleCase(DOOM_BASE), subLabel: `Delve ${tier}` };
}

// Whether a key belongs to a multi-variant boss (raid or otherwise) that
// should be collapsed into one row + drill-down, rather than shown as its
// own flat entry per variant. Independent of categorize() - a grouped boss
// keeps its normal category (e.g. The Nightmare stays under "Bosses").
export function isGroupedVariant(key: string): boolean {
  const tfa = normalize(key);
  if (tfa.startsWith('fractured archive')) {
    return tfa === 'fractured archive' || TFA_PERSONAL_BEST_PATTERN.test(tfa);
  }
  const lower = key.trim().toLowerCase();
  return tzhaarChallengeNumber(key) !== undefined
    || parseCoxRunOnVariant(key) !== null
    || parseAwakenedVariant(key) !== null
    || parseDoomDelveVariant(key) !== null
    || GROUPED_BOSS_PREFIXES.some((p) => lower === p || lower.startsWith(`${p} -`));
}

export function categorize(bossKey: string): Category {
  if (isRaid(bossKey)) return 'Raids';
  if (tzhaarChallengeNumber(bossKey) !== undefined) return 'Minigames & Challenges';
  if (matchesCurated(bossKey, SLAYER_MONSTERS)) return 'Slayer Monsters';
  if (matchesCurated(bossKey, MINIGAMES)) return 'Minigames & Challenges';
  if (TIMED_DOOM_DELVE_PATTERN.test(normalize(bossKey))) return 'Bosses';
  if (matchesCurated(bossKey, KNOWN_BOSSES)) return 'Bosses';
  // Same run-on-phrase issue as isRaid() above, but for The Nightmare's
  // bare/no-"the" sync format (e.g. "nightmare 6+ players" instead of "the
  // nightmare - fastest overall (6+ players)"). matchesCurated() can't catch
  // this via the generic curated-list check without risking false matches
  // for other curated names, so it's handled with its own narrow check here.
  if (normalize(bossKey).startsWith('nightmare ')) return 'Bosses';
  return 'Other';
}

interface RaidVariant {
  key: string;
  base: string;
  mode: string;
  heading: string;
  subLabel: string;
}

function parseRaidVariant(bossKey: string): RaidVariant {
  const normalized = normalize(bossKey);
  const tfa = normalized.match(TFA_PERSONAL_BEST_PATTERN);
  if (tfa || normalized === 'fractured archive') {
    const base = 'fractured archive';
    const mode = tfa?.[1] ?? '';
    return {
      key: bossKey,
      base,
      mode,
      heading: mode ? `${titleCase(base)} - ${titleCase(mode)}` : titleCase(base),
      subLabel: tfa ? titleCase(normalized.split(' - ').at(-1)!) : 'Overall',
    };
  }
  const challengeNumber = tzhaarChallengeNumber(bossKey);
  if (challengeNumber !== undefined) {
    return {
      key: bossKey,
      base: TZHAAR_CHALLENGE_BASE,
      mode: '',
      heading: TZHAAR_CHALLENGE_HEADING,
      subLabel: String(challengeNumber),
    };
  }

  const coxRunOn = parseCoxRunOnVariant(bossKey);
  if (coxRunOn) return coxRunOn;

  const awakened = parseAwakenedVariant(bossKey);
  if (awakened) return awakened;

  const doomDelve = parseDoomDelveVariant(bossKey);
  if (doomDelve) return doomDelve;

  const segments = bossKey.trim().toLowerCase().split(' - ').map((s) => s.trim());
  const base = segments[0];
  const mode = segments.slice(1, -1).join(' - ');
  const heading = mode ? `${titleCase(base)} - ${titleCase(mode)}` : titleCase(base);
  const isBareOverall = segments.length === 1;
  const subLabel = isBareOverall ? 'Overall' : titleCase(segments[segments.length - 1]);
  return { key: bossKey, base, mode, heading, subLabel };
}

function teamSizeRank(subLabel: string): number {
  const lower = subLabel.toLowerCase();
  if (lower === 'normal') return 0;
  if (lower.includes('solo')) return 1;
  if (lower === 'awakened') return 2;
  // An open-ended "N+" tier (Delve 8+, 6+ Players) sorts right after N.
  const match = lower.match(/(\d+)(\+)?/);
  if (!match) return 999;
  return Number(match[1]) + (match[2] ? 0.5 : 0);
}

function variantRank(subLabel: string): number {
  return subLabel.toLowerCase().startsWith('fastest overall') ? 0 : 1;
}

// Community team-size nicknames, e.g. "Fastest Overall (3 Player)" -> "Trio".
// Anything above Trio just gets "N-Man", which is how OSRS players refer to it.
const SIZE_NICKNAMES: Record<number, string> = { 1: 'Solo', 2: 'Duo', 3: 'Trio' };

// Pulls the player-count portion out of a variant label, e.g.
// "Fastest Overall (4 Player Hard Mode)" -> "4-Man", or a capped/mass size
// like "Fastest Overall (6+ Players)" -> "6+". Returns null for labels with
// no team size at all (e.g. the legacy "(Former)" entries), so callers can
// fall back to showing the full label instead of a made-up size.
function sizeLabel(label: string): string | null {
  const lower = label.toLowerCase();
  if (/\bsolo\b/.test(lower)) return 'Solo';
  const match = lower.match(/(\d+)(\+)?\s*players?/);
  if (!match) return null;
  const n = Number(match[1]);
  if (match[2]) return `${n}+`;
  return SIZE_NICKNAMES[n] ?? `${n}-Man`;
}

export type VariantKind = 'Overall' | 'Room' | 'Other' | 'Legacy';

function variantKind(label: string): VariantKind {
  const lower = label.toLowerCase();
  // Pre-team-size-split stats (frozen at whatever a player's best was when
  // Jagex introduced per-size tracking) aren't a real team size and don't
  // belong mixed into Room/Overall - keep them together and clearly set apart
  // instead of splitting them across Room/Other by whatever word comes first.
  if (lower.includes('(former)')) return 'Legacy';
  if (lower === 'overall') return 'Overall';
  if (lower.startsWith('fastest overall')) return 'Overall';
  if (lower.startsWith('fastest room')) return 'Room';
  return 'Other';
}

export interface VariantKindGroup {
  kind: VariantKind;
  variants: { key: string; label: string; sizeLabel: string }[];
}

// Splits a mode's flat variant list (Fastest Overall/Room x team size, plus
// any oddballs like the legacy "(Former)" entries) into Overall/Room/Other/
// Legacy buckets, each sorted and re-labeled by team size (Solo/Duo/Trio/
// 4-Man/...) so the UI can offer "pick a type, then a size" instead of one
// long list.
export function groupVariantsByKind(variants: { key: string; label: string }[]): VariantKindGroup[] {
  const byKind = new Map<VariantKind, { key: string; label: string }[]>();
  for (const v of variants) {
    const kind = variantKind(v.label);
    if (!byKind.has(kind)) byKind.set(kind, []);
    byKind.get(kind)!.push(v);
  }

  const kindOrder: VariantKind[] = ['Overall', 'Room', 'Other', 'Legacy'];
  return kindOrder
    .filter((kind) => byKind.has(kind))
    .map((kind) => ({
      kind,
      variants: byKind
        .get(kind)!
        .sort((a, b) => teamSizeRank(a.label) - teamSizeRank(b.label))
        .map((v) => ({ key: v.key, label: v.label, sizeLabel: sizeLabel(v.label) ?? v.label })),
    }));
}

export interface RaidGroup {
  heading: string;
  variants: { key: string; label: string }[];
}

export interface CategoryGroup {
  category: Category;
  raidGroups?: RaidGroup[];
  items?: { key: string; label: string }[];
}

export function groupBosses(bosses: string[]): CategoryGroup[] {
  const byCategory = new Map<Category, string[]>();
  for (const boss of bosses) {
    const category = categorize(boss);
    if (!byCategory.has(category)) byCategory.set(category, []);
    byCategory.get(category)!.push(boss);
  }

  return CATEGORY_ORDER.filter((category) => byCategory.has(category)).map((category) => {
    const keys = byCategory.get(category)!;
    const groupedKeys = keys.filter((key) => isGroupedVariant(key));
    const flatKeys = keys.filter((key) => !isGroupedVariant(key));

    const items = flatKeys.length
      ? flatKeys.map((key) => ({ key, label: titleCase(key) })).sort((a, b) => a.label.localeCompare(b.label))
      : undefined;

    if (!groupedKeys.length) {
      return { category, items };
    }

    const variantsByHeading = new Map<string, RaidVariant[]>();
    for (const key of groupedKeys) {
      const variant = parseRaidVariant(key);
      if (!variantsByHeading.has(variant.heading)) variantsByHeading.set(variant.heading, []);
      variantsByHeading.get(variant.heading)!.push(variant);
    }

    const raidGroups = Array.from(variantsByHeading.values())
      .map((variants) => {
        const sorted = variants.sort(
          (a, b) => teamSizeRank(a.subLabel) - teamSizeRank(b.subLabel) || variantRank(a.subLabel) - variantRank(b.subLabel)
        );
        return {
          heading: variants[0].heading,
          base: variants[0].base,
          mode: variants[0].mode,
          variants: sorted.map((v) => ({ key: v.key, label: v.subLabel })),
        };
      })
      .sort((a, b) => a.base.localeCompare(b.base) || (MODE_PRIORITY[a.mode] ?? (a.mode ? 50 : 0)) - (MODE_PRIORITY[b.mode] ?? (b.mode ? 50 : 0)))
      .map(({ heading, variants }) => ({ heading, variants }));

    return { category, raidGroups, items };
  });
}

export interface RaidBase {
  base: string;
  label: string;
}

// Collapses a list of grouped headings (which may include several modes for
// the same base, e.g. "Chambers Of Xeric" + "Chambers Of Xeric - Challenge
// Mode") down to one row per base.
export function basesFromGroups(groups: RaidGroup[]): RaidBase[] {
  const seen = new Map<string, RaidBase>();
  for (const group of groups) {
    const label = group.heading.split(' - ')[0];
    const base = label.toLowerCase();
    if (!seen.has(base)) seen.set(base, { base, label });
  }
  return Array.from(seen.values()).sort((a, b) => a.label.localeCompare(b.label));
}

// One row per grouped boss (raid or otherwise, ignoring mode) - used by
// comboboxes that collapse a multi-variant boss's dozen+ variants down to a
// single entry point. Searches every category, since a grouped boss like The
// Nightmare stays under "Bosses" rather than "Raids".
export function getRaidBases(bosses: string[]): RaidBase[] {
  const allGroups = groupBosses(bosses).flatMap((g) => g.raidGroups ?? []);
  return basesFromGroups(allGroups);
}

export interface RaidMode {
  modeLabel: string;
  variants: { key: string; label: string }[];
}

export interface PlayerRaidVariant {
  key: string;
  label: string;
  kind: VariantKind;
  timeSeconds: number;
  rank: number;
  updatedAt: string;
}

export interface PlayerRaidGroup {
  heading: string;
  summary: PlayerRaidVariant;
  variants: PlayerRaidVariant[];
}

export interface PlayerPb {
  boss: string;
  timeSeconds: number;
  rank: number;
  updatedAt: string;
}

const KIND_PREFERENCE: VariantKind[] = ['Overall', 'Room', 'Other', 'Legacy'];

// Picks the variant to show on a group's collapsed summary row: the fastest
// Overall-kind variant if any exist (a Room split is a different, inherently
// faster metric than a full clear, so it's never allowed to win here even if
// numerically lower), otherwise the fastest variant of the next-preferred
// kind present. Rank/Recorded always come from this same variant, so the
// summary row's date never gets detached from the time it's paired with.
function pickFastestSummary(variants: PlayerRaidVariant[]): PlayerRaidVariant {
  for (const kind of KIND_PREFERENCE) {
    const ofKind = variants.filter((v) => v.kind === kind);
    if (ofKind.length > 0) {
      return ofKind.reduce((fastest, v) => (v.timeSeconds < fastest.timeSeconds ? v : fastest));
    }
  }
  return variants[0];
}

// Deepest tier reached (highest teamSizeRank, so "Delve 8+" beats "Delve 8"),
// with the fastest time breaking a tie between duplicate keys for one tier.
function pickDeepestSummary(variants: (PlayerRaidVariant & { subLabel: string })[]): PlayerRaidVariant {
  return variants.reduce((best, v) => {
    const depth = teamSizeRank(v.subLabel) - teamSizeRank(best.subLabel);
    return depth > 0 || (depth === 0 && v.timeSeconds < best.timeSeconds) ? v : best;
  });
}

type SummaryRule = 'fastest' | 'deepest';

// Which variant a grouped boss's collapsed row summarizes. Anything not
// listed uses the fastest-time rule. Doom's delve tiers are separate
// progress milestones rather than interchangeable team sizes, so its row
// shows how deep the player has got instead of their quickest (shallowest)
// tier.
const SUMMARY_RULE_BY_BASE: Record<string, SummaryRule> = {
  [DOOM_BASE]: 'deepest',
};

function pickSummary(base: string, variants: (PlayerRaidVariant & { subLabel: string })[]): PlayerRaidVariant {
  const summary = SUMMARY_RULE_BY_BASE[base] === 'deepest' ? pickDeepestSummary(variants) : pickFastestSummary(variants);
  const { subLabel: _subLabel, ...rest } = summary as PlayerRaidVariant & { subLabel: string };
  return rest;
}

// Groups a player's own synced PBs (not just boss-key strings, since the
// summary row needs each variant's time/rank/date) into one entry per
// raid+mode heading, for the player results page - see
// docs/superpowers/specs/2026-07-08-player-page-raid-grouping-design.md.
export function groupPlayerRaidPbs(pbs: PlayerPb[]): { groups: PlayerRaidGroup[]; flat: PlayerPb[] } {
  const groupedPbs = pbs.filter((pb) => isGroupedVariant(pb.boss));
  const flat = pbs.filter((pb) => !isGroupedVariant(pb.boss));

  // subLabel carries the raw parsed text (e.g. "Fastest Overall (3 Players)")
  // needed for sorting/kind classification - the friendly `label` (nickname
  // like "Trio") is derived from it but isn't itself sortable by team size.
  const byHeading = new Map<string, (PlayerRaidVariant & { subLabel: string })[]>();
  const baseByHeading = new Map<string, string>();
  for (const pb of groupedPbs) {
    const variant = parseRaidVariant(pb.boss);
    const entry = {
      key: pb.boss,
      label: sizeLabel(variant.subLabel) ?? variant.subLabel,
      kind: variantKind(variant.subLabel),
      timeSeconds: pb.timeSeconds,
      rank: pb.rank,
      updatedAt: pb.updatedAt,
      subLabel: variant.subLabel,
    };
    if (!byHeading.has(variant.heading)) byHeading.set(variant.heading, []);
    byHeading.get(variant.heading)!.push(entry);
    baseByHeading.set(variant.heading, variant.base);
  }

  const groups = Array.from(byHeading.entries())
    .map(([heading, variants]) => {
      const summary = pickSummary(baseByHeading.get(heading)!, variants);
      const sorted = variants
        .sort((a, b) => teamSizeRank(a.subLabel) - teamSizeRank(b.subLabel) || variantRank(a.subLabel) - variantRank(b.subLabel))
        .map(({ subLabel: _subLabel, ...rest }) => rest);
      // A mode that tracks both a Room time and an Overall time per team
      // size (e.g. Tombs of Amascut - Expert) would otherwise render two
      // different times under the exact same bare size label (two
      // indistinguishable "4-Man" rows). Only suffix labels that actually
      // collide with another one in the same group - checking "does this
      // group mix kinds at all" over-fired on labels that were already
      // unique on their own (a lone bare "Overall" became "Overall -
      // Overall"; a Legacy "(Former)" label, already self-describing, got a
      // pointless "- Legacy" appended).
      const labelCounts = new Map<string, number>();
      for (const v of sorted) labelCounts.set(v.label, (labelCounts.get(v.label) ?? 0) + 1);
      const labeled = sorted.map((v) => (labelCounts.get(v.label)! > 1 ? { ...v, label: `${v.label} - ${v.kind}` } : v));
      // The summary is a single number with no adjacent counterpart to
      // confuse it with, so it keeps the plain size label - the suffix only
      // earns its keep in the expanded list, where two same-size rows would
      // otherwise be indistinguishable.
      return { heading, summary, variants: labeled };
    })
    .sort((a, b) => a.heading.localeCompare(b.heading));

  return { groups, flat };
}

// All modes (Entry, Normal, Hard/Challenge Mode/Expert) for a single grouped
// boss base, each with its own list of room/overall/team-size variants.
// "Normal" matches the in-game difficulty label (as opposed to Hard
// Mode/Challenge Mode/Expert Mode), rather than an internal placeholder like
// "Regular". Bosses with no mode split (e.g. The Nightmare) just get one
// "Normal" entry.
export function getRaidModes(bosses: string[], base: string): RaidMode[] {
  const allGroups = groupBosses(bosses).flatMap((g) => g.raidGroups ?? []);
  const baseLabel = normalize(base) === TZHAAR_CHALLENGE_BASE ? TZHAAR_CHALLENGE_HEADING : titleCase(base);
  return allGroups
    .filter((g) => g.heading === baseLabel || g.heading.startsWith(`${baseLabel} - `))
    .map((g) => ({
      modeLabel: g.heading === baseLabel ? (normalize(base) === 'fractured archive' ? 'Overall' : 'Normal') : g.heading.slice(baseLabel.length + 3),
      variants: g.variants,
    }));
}

// Returns the shared picker base for any grouped key. TzHaar challenges do
// not share a literal key prefix, so the boss page cannot derive this by
// splitting on " - " the way it can for raid variants.
export function groupedBaseForKey(key: string): string {
  return parseRaidVariant(key).base;
}
