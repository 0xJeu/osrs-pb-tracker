import { createHash } from 'node:crypto';

export const origin = 'https://www.osrspb.com';

export type Pb = { boss: string; timeSeconds: number; rank: number };
export type BossCard = Pb & { displayName: string; total?: number };

// Mirror frontend/src/lib/format.ts.
export function formatTime(totalSeconds: number): string {
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  const hasFraction = Math.abs(s - Math.round(s)) > 0.001;
  const secStr = hasFraction
    ? s.toFixed(2).padStart(5, '0')
    : String(Math.round(s)).padStart(2, '0');

  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${secStr}`;
  }
  return `${m}:${secStr}`;
}

export function titleCase(str: string): string {
  return str.replace(/\w\S*/g, (t) => t.charAt(0).toUpperCase() + t.slice(1));
}

// Mirror frontend/src/lib/bossIcons.ts.
const ALIASES: Record<string, string> = {
  'duke_sucellus_(awakened)': 'duke_sucellus',
  'leviathan_(awakened)': 'leviathan',
  'vardorvis_(awakened)': 'vardorvis',
  'whisperer_(awakened)': 'whisperer',
  demonic_brutus: 'brutus',
  sol_heredit: 'fortis_colosseum',
  tzkal_zuk: 'inferno',
  fight_caves: 'tzhaar_fight_cave',
  "tzhaar_ket_raks_challenges": 'tztok_jad',
  tzhaar_ket_raks_first_challenge: 'tztok_jad',
  tzhaar_ket_raks_second_challenge: 'tztok_jad',
  tzhaar_ket_raks_third_challenge: 'tztok_jad',
  tzhaar_ket_raks_fourth_challenge: 'tztok_jad',
  tzhaar_ket_raks_fifth_challenge: 'tztok_jad',
  tzhaar_ket_raks_sixth_challenge: 'tztok_jad',
};

function slugFor(bossKey: string): string | undefined {
  if (!bossKey || !bossKey.trim()) return undefined;
  let base = bossKey.trim().toLowerCase();
  const dash = base.indexOf(' - ');
  if (dash >= 0) base = base.slice(0, dash);
  if (base.startsWith('the ')) base = base.slice(4);
  return base.replace(/'/g, '').replace(/ /g, '_').replace(/-/g, '_');
}

export function resolveBossSlug(boss: string): string | undefined {
  const slug = slugFor(boss);
  if (!slug) return undefined;
  return ALIASES[slug] ?? slug;
}

// Mirror bossTitleParts(boss).primary in frontend/src/lib/format.ts.
export function bossFamily(boss: string) {
  return titleCase(boss.split(' - ', 1)[0]);
}

// Mirror bossTitleParts(boss).secondary in frontend/src/lib/format.ts.
export function bossVariant(boss: string) {
  return titleCase(boss.split(' - ').slice(1).join(' - '));
}

// Mirror frontend/src/lib/bossBanners.ts. Artwork © Jagex Ltd.
const nightmareBanner = '/banners/the-nightmare.png';
export const BOSS_BANNERS: Record<string, string> = {
  theatre_of_blood: '/banners/theatre-of-blood-artwork.jpg',
  chambers_of_xeric: '/banners/chambers-of-xeric-artwork.jpg',
  tombs_of_amascut: '/banners/tombs-of-amascut-1.jpg',
  inferno: '/banners/tzkal-zuk-artwork.jpg',
  fortis_colosseum: '/banners/fortis-colosseum-colossi-concept-art.jpg',

  abyssal_sire: '/banners/abyssal-sire-phase-1.png',
  alchemical_hydra: '/banners/alchemical-hydra-serpentine.png',
  amoxliatl: '/banners/amoxliatl.png',
  araxxor: '/banners/araxxor.png',
  artio: '/banners/artio.png',
  barbarian_assault: '/banners/barbarian-assault-gameplay.jpg',
  brutus: '/banners/demonic-brutus.png',
  bryophyta: '/banners/bryophyta.png',
  callisto: '/banners/callisto.png',
  calvarion: '/banners/calvar-ion.png',
  cerberus: '/banners/cerberus.png',
  chaos_elemental: '/banners/chaos-elemental.png',
  chaos_fanatic: '/banners/chaos-fanatic.png',
  commander_zilyana: '/banners/commander-zilyana.png',
  corporeal_beast: '/banners/corporeal-beast.png',
  corrupted_gauntlet: '/banners/the-corrupted-gauntlet.png',
  crazy_archaeologist: '/banners/crazy-archaeologist.png',
  dagannoth_prime: '/banners/dagannoth-prime.png',
  dagannoth_rex: '/banners/dagannoth-rex.png',
  dagannoth_supreme: '/banners/dagannoth-supreme.png',
  deranged_archaeologist: '/banners/deranged-archaeologist.png',
  doom_of_mokhaiotl: '/banners/doom-of-mokhaiotl.png',
  duke_sucellus: '/banners/duke-sucellus.png',
  fragment_of_seren: '/banners/fragment-of-seren.png',
  galvek: '/banners/galvek.png',
  gauntlet: '/banners/the-gauntlet.png',
  general_graardor: '/banners/general-graardor.png',
  giant_mole: '/banners/giant-mole.png',
  grotesque_guardians: '/banners/dawn.png',
  guardians_of_the_rift: '/banners/guardians-of-the-rift.jpg',
  hallowed_sepulchre: '/banners/hallowed-sepulchre-lobby.png',
  hespori: '/banners/hespori.png',
  hueycoatl: '/banners/the-hueycoatl.png',
  kalphite_queen: '/banners/kalphite-queen.png',
  king_black_dragon: '/banners/king-black-dragon.png',
  kraken: '/banners/kraken.png',
  kreearra: '/banners/kree-arra.png',
  kril_tsutsaroth: '/banners/k-ril-tsutsaroth.png',
  leviathan: '/banners/the-leviathan.png',
  maggot_king: '/banners/maggot-king.png',
  mimic: '/banners/the-mimic.png',
  nex: '/banners/nex.png',
  nightmare: nightmareBanner,
  obor: '/banners/obor.png',
  phantom_muspah: '/banners/phantom-muspah-ranged.png',
  phosanis_nightmare: nightmareBanner,
  royal_titans: '/banners/eldric-the-ice-king.png',
  sarachnis: '/banners/sarachnis.png',
  scorpia: '/banners/scorpia.png',
  scurrius: '/banners/scurrius.png',
  shellbane_gryphon: '/banners/shellbane-gryphon.png',
  skotizo: '/banners/skotizo.png',
  spindel: '/banners/spindel.png',
  tempoross: '/banners/tempoross.png',
  thermonuclear_smoke_devil: '/banners/thermonuclear-smoke-devil.png',
  tzhaar_fight_cave: '/banners/tzhaar-fight-cave.jpg',
  tztok_jad: '/banners/tztok-jad.png',
  vardorvis: '/banners/vardorvis.png',
  venenatis: '/banners/venenatis.png',
  vetion: '/banners/vet-ion.png',
  vorkath: '/banners/vorkath.png',
  whisperer: '/banners/the-whisperer.png',
  wintertodt: '/banners/howling-snow-storm.gif',
  yama: '/banners/yama.png',
  zalcano: '/banners/zalcano-weakened.png',
  zulrah: '/banners/zulrah-serpentine.png',
};

export function bossBanner(boss: string) {
  const slug = resolveBossSlug(boss);
  return slug && Object.hasOwn(BOSS_BANNERS, slug) ? BOSS_BANNERS[slug] : undefined;
}

// Mirror frontend/src/lib/dedupe.ts: preserve regular-mode entries alongside variants.
function hideAmbiguousBaseEntries<T>(items: T[], _getName: (item: T) => string): T[] {
  return items;
}

export type Summary = { displayName: string; count: number; top25: number; best: Pb };
export type Card = BossCard | Summary;

// Bump CARD_DESIGN_VERSION whenever any card layout, font, colour or asset rule changes.
export const CARD_DESIGN_VERSION = '2026-12-15-signature';

export function cardVersion(card: Card, design = CARD_DESIGN_VERSION): string {
  const fingerprint = 'best' in card
    ? ['player', card.displayName, card.count, card.top25, card.best.boss, card.best.timeSeconds, card.best.rank]
    : ['boss', card.boss, card.displayName, card.timeSeconds, card.rank];
  return createHash('sha256').update(design + '\n' + JSON.stringify(fingerprint)).digest('hex').slice(0, 10);
}

export function playerSummary(displayName: string, pbs: Pb[]): Summary | undefined {
  const visible = hideAmbiguousBaseEntries(pbs, pb => pb.boss);
  if (!visible.length) return;
  const ranked = [...visible].sort((a, b) => a.rank - b.rank || a.boss.localeCompare(b.boss));
  return {
    displayName, count: visible.length, top25: visible.filter(pb => pb.rank <= 25).length,
    best: ranked[0],
  };
}

export function validHighlight(params: URLSearchParams) {
  const name = params.get('highlight')?.trim();
  return name && /^[A-Za-z0-9 _-]{1,12}$/.test(name) ? name : undefined;
}

export function canonicalUrl(path: string, displayName?: string) {
  return origin + path + (displayName ? '?highlight=' + encodeURIComponent(displayName) : '');
}

export function cardUrl(card: Card, path: string, highlight?: string) {
  const url = canonicalUrl('/api/share' + path + '/card.png', highlight);
  return url + (highlight ? '&v=' : '?v=') + cardVersion(card);
}

function escapeHtml(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

const site = 'OSRS PB Tracker';
export const missingHtml = `<!doctype html><title>${site}</title><meta property="og:title" content="${site}">`;

function metadata(card: Card) {
  if ('best' in card) {
    const { displayName, best, count, top25 } = card;
    return {
      title: `${displayName} · ${site}`,
      alt: `${displayName}: best #${best.rank} ${bossFamily(best.boss)}, ${count} PBs, ${top25} top 25`,
    };
  }
  const boss = titleCase(card.boss);
  const time = formatTime(card.timeSeconds);
  return {
    title: card.total === undefined
      ? `${card.displayName} - ${boss} PB ${time}`
      : `${boss} leaderboard - ${site}`,
    alt: `${boss} · ${card.displayName} · ${time} · Rank #${card.rank}`,
  };
}

export function shareHtml(card: Card, path: string, highlight?: string) {
  const meta = metadata(card);
  const title = escapeHtml(meta.title);
  const alt = escapeHtml(meta.alt);
  const page = escapeHtml(canonicalUrl(path, highlight));
  const image = escapeHtml(cardUrl(card, path, highlight));
  return `<!doctype html>
<html><head>
<meta charset="utf-8">
<title>${title}</title>
<meta property="og:type" content="website">
<meta property="og:title" content="${title}">
<meta name="twitter:title" content="${title}">
<meta property="og:url" content="${page}">
<meta property="og:image" content="${image}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${alt}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:image" content="${image}">
<meta name="theme-color" content="#ff981f">
</head><body><a href="${page}">${title}</a></body></html>`;
}
