export const origin = 'https://www.osrspb.com';

export type Pb = { boss: string; timeSeconds: number; rank: number };
export type Card = Pb & { displayName: string; total?: number };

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

// Mirror frontend/src/lib/dedupe.ts: preserve regular-mode entries alongside variants.
function hideAmbiguousBaseEntries<T>(items: T[], _getName: (item: T) => string): T[] {
  return items;
}

export function bestPb(pbs: Pb[]): Pb | undefined {
  const visible = hideAmbiguousBaseEntries(pbs, pb => pb.boss);
  return [...visible].sort((a, b) => a.rank - b.rank || a.boss.localeCompare(b.boss))[0];
}

export function validHighlight(params: URLSearchParams) {
  const name = params.get('highlight')?.trim();
  return name && /^[A-Za-z0-9 _-]{1,12}$/.test(name) ? name : undefined;
}

export function canonicalUrl(path: string, displayName?: string) {
  return origin + path + (displayName ? '?highlight=' + encodeURIComponent(displayName) : '');
}

function escapeHtml(value: string) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

const site = 'OSRS PB Tracker';
export const missingHtml = `<!doctype html><title>${site}</title><meta property="og:title" content="${site}">`;

export function shareHtml(card: Card, path: string, highlight?: string) {
  const boss = titleCase(card.boss);
  const time = formatTime(card.timeSeconds);
  const title = escapeHtml(card.total === undefined
    ? `${card.displayName} - ${boss} PB ${time}`
    : `${boss} leaderboard - ${site}`);
  const description = escapeHtml(card.total === undefined
    ? `Rank #${card.rank} on the ${boss} leaderboard. ${site}.`
    : `#1 ${card.displayName} in ${time}. ${card.total} players ranked.`);
  const page = escapeHtml(canonicalUrl(path, highlight));
  const image = escapeHtml(canonicalUrl('/api/share' + path + '/card.png', highlight));
  const alt = escapeHtml(`${boss} · ${card.displayName} · ${time} · Rank #${card.rank}`);
  return `<!doctype html>
<html><head>
<meta charset="utf-8">
<title>${title}</title>
<meta property="og:site_name" content="${site}">
<meta property="og:type" content="website">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">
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
