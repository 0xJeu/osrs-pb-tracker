import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { initWasm, Resvg } from '@resvg/resvg-wasm';
import satori, { init, type Font } from 'satori/standalone';
import { bossBanner, bossFamily, bossVariant, formatTime, origin, resolveBossSlug, titleCase, type BossCard, type Card, type Summary } from './shareCard.js';

const assets = new Map<string, Promise<ArrayBuffer | undefined>>();
// Only transient failures get an entry. The cooldown keeps an outage from
// turning every card request into another fetch.
const retryAt = new Map<string, number>();
const RETRY_COOLDOWN_MS = 60_000;

async function fetchAsset(path: string) {
  try {
    const response = await fetch(origin + path, {
      headers: { 'User-Agent': 'osrs-pb-tracker-share-card (+https://www.osrspb.com)' },
      signal: AbortSignal.timeout(2000),
    });
    const type = path.endsWith('.png') ? 'image/png' : path.endsWith('.jpg') ? 'image/jpeg' : 'font/ttf';
    if (response.status === 200 && response.headers.get('content-type')?.startsWith(type)) {
      return await response.arrayBuffer();
    }
    if (response.status === 429 || response.status >= 500) retryAt.set(path, Date.now() + RETRY_COOLDOWN_MS);
  } catch {
    // Network errors and timeouts use the same fallback as a missing file, but not for good.
    retryAt.set(path, Date.now() + RETRY_COOLDOWN_MS);
  }
  console.warn(path);
}

async function asset(path: string, onTransientFailure?: () => void) {
  if (Date.now() >= (retryAt.get(path) ?? Infinity)) {
    retryAt.delete(path);
    assets.delete(path);
  }
  if (!assets.has(path)) assets.set(path, fetchAsset(path));
  const data = await assets.get(path)!;
  if (retryAt.has(path)) onTransientFailure?.();
  return data;
}

export async function loadIcon(boss: string, onTransientFailure?: () => void) {
  const slug = resolveBossSlug(boss);
  if (slug) return asset('/boss-icons/' + encodeURIComponent(slug) + '.png', onTransientFailure);
}

function box(style: Record<string, string | number>, children: unknown) {
  return { type: 'div', props: { style: { display: 'flex', ...style }, children } };
}

const orange = '#ff981f';

function line(text: string, fontSize: number, color: string, fontWeight = 400) {
  return box({
    fontSize, color, fontWeight, width: 770, whiteSpace: 'nowrap',
    overflow: 'hidden', textOverflow: 'ellipsis', textShadow: '1px 1px 0 rgba(0,0,0,.9)',
  }, text);
}

// @vercel/og 1.0.3 bundles a CommonJS HarfBuzz loader into ESM (require is
// undefined on Node 22). Use its pinned engines with its own runtime assets.
async function initialize() {
  const dist = join(process.cwd(), 'node_modules/@vercel/og/dist');
  const [geist] = await Promise.all([
    readFile(join(dist, 'Geist-Regular.ttf')),
    readFile(join(dist, 'yoga.wasm')).then(data => init(data)),
    readFile(join(dist, 'resvg.wasm')).then(data => initWasm(data)),
  ]);
  return geist;
}

let ready: ReturnType<typeof initialize> | undefined;

function bossIcon(title: string, icon: ArrayBuffer | undefined, size: number) {
  return icon ? {
    type: 'img',
    props: {
      width: size, height: size, style: { imageRendering: 'pixelated', objectFit: 'contain' },
      src: 'data:image/png;base64,' + Buffer.from(icon).toString('base64'),
    },
  } : title.charAt(0);
}

export async function loadBanner(boss: string, onTransientFailure?: () => void) {
  const path = bossBanner(boss);
  if (!path || path.endsWith('.gif')) return;
  const data = await asset(path, onTransientFailure);
  if (data) {
    const type = path.endsWith('.jpg') ? 'image/jpeg' : 'image/png';
    return 'data:' + type + ';base64,' + Buffer.from(data).toString('base64');
  }
}

function layer(left: number, top: number, width: number, height: number) {
  return { position: 'absolute', left, top, width, height };
}

async function measure(text: string, style: { fontSize: number; fontWeight: number }, fonts: Font[]) {
  let width = 0;
  await satori(box({ ...style, lineHeight: 1, whiteSpace: 'nowrap' }, text), {
    fonts, height: style.fontSize, embedFont: false, onNodeDetected: node => { width = node.width; },
  });
  return width;
}

export function fitFont(size: number, width: number, measured: number) {
  return Math.min(size, Math.floor(size * width / measured));
}

export function fitTime(measured: number) {
  const width = Math.max(250, Math.min(400, measured));
  return { width, fontSize: fitFont(100, width, measured) };
}

export function statsText(count: number, top25: number) {
  const label = count === 1 ? 'PB' : 'PBs';
  return top25 ? [String(count), label, String(top25), 'in top 25'] : [`${count} ${label} tracked`];
}

function artwork(banner: string, nameRight: number) {
  const area = layer(0, 0, 1200, 444);
  return box({
    ...area, overflow: 'hidden', backgroundImage: 'linear-gradient(100deg,#0c0c0e 30%,#391515 100%)',
  }, [
    { type: 'img', props: { src: banner, style: { ...layer(396, 0, 804, 444), display: 'flex', objectFit: 'cover' } } },
    box({
      ...area,
      backgroundImage: 'linear-gradient(90deg,#0c0c0e 0%,#0c0c0e 31%,rgba(12,12,14,.92) 42%,rgba(12,12,14,.05) 72%)',
    }, null),
    box({
      ...area, backgroundImage: 'linear-gradient(180deg,rgba(12,12,14,0) 72%,rgba(12,12,14,.55) 100%)',
    }, null),
    nameRight > 480 && box({
      ...area,
      backgroundImage: `linear-gradient(90deg,rgba(12,12,14,.6) ${nameRight}px,rgba(12,12,14,0) ${nameRight + 240}px)`,
    }, null),
    box({
      ...layer(1016, 385, 170, 43), backgroundColor: 'rgba(12,12,14,.78)', color: '#e8e0d6',
      fontSize: 31, alignItems: 'center', justifyContent: 'center',
    }, 'Art © Jagex'),
  ]);
}

async function summaryContent(card: Summary, fonts: Font[], banner?: string) {
  const { displayName, best, count, top25 } = card;
  const rank = '#' + best.rank;
  const time = formatTime(best.timeSeconds);
  const family = bossFamily(best.boss);
  const variant = bossVariant(best.boss);
  const [nameWidth, rankWidth, timeWidth, familyWidth, variantWidth] = await Promise.all([
    measure(displayName, { fontSize: 160, fontWeight: 700 }, fonts),
    measure(rank, { fontSize: 107, fontWeight: 700 }, fonts),
    measure(time, { fontSize: 100, fontWeight: 700 }, fonts),
    measure(family, { fontSize: 70, fontWeight: 700 }, fonts),
    variant ? measure(variant, { fontSize: 56, fontWeight: 400 }, fonts) : 0,
  ]);
  const clock = fitTime(timeWidth);
  const timeLeft = 1142 - clock.width;
  const column = timeLeft - 24 - 313;
  const title = { width: column, overflow: 'hidden', textOverflow: 'ellipsis' };
  const bold = { fontWeight: 700, color: orange };
  const [total, label, placed, suffix] = statsText(count, top25);
  return box({
    width: 1200, height: 630, backgroundColor: '#0c0c0e', color: 'white', lineHeight: 1, whiteSpace: 'nowrap',
  }, [
    banner && artwork(banner, 52 + Math.min(nameWidth, 1096)),
    box({
      ...layer(60, 46, 1080, 62), ...bold, alignItems: 'center', fontSize: 44, letterSpacing: 2,
    }, 'OSRSPB.COM'),
    box({
      ...layer(52, 107, 1096, 173), alignItems: 'center', fontWeight: 700, color: '#ffff00',
      fontSize: fitFont(160, 1096, nameWidth),
    }, displayName),
    box({ ...layer(61, 294, 1078, 82), alignItems: 'center', fontSize: 65 }, top25 ? [
      box(bold, total),
      box({ marginLeft: 14 }, label),
      box({ width: 11, height: 11, backgroundColor: '#a77a43', margin: '0 29px' }, null),
      box(bold, placed),
      box({ marginLeft: 14 }, suffix),
    ] : box({ fontWeight: 700 }, total)),
    box({ ...layer(0, 438, 1200, 192), backgroundImage: 'linear-gradient(180deg,#281c13,#15100e)' }, null),
    box({ ...layer(0, 438, 1200, 5), backgroundColor: '#ae6724' }, null),
    box({ ...layer(0, 443, 1200, 4), backgroundColor: '#48301c' }, null),
    box({
      ...layer(53, 448, 212, 169), ...bold, alignItems: 'center', fontSize: fitFont(107, 212, rankWidth),
    }, rank),
    box({ ...layer(275, 478, 4, 113), backgroundColor: '#705035' }, null),
    box({ ...layer(313, 445, column, 184), flexDirection: 'column', justifyContent: 'center' }, [
      box({ ...title, fontWeight: 700, fontSize: Math.max(44, fitFont(70, column, familyWidth)) }, family),
      variant && box({
        ...title, marginTop: 7, color: '#ffda9b', fontSize: Math.max(36, fitFont(56, column, variantWidth)),
      }, variant),
    ]),
    box({
      ...layer(timeLeft, 448, clock.width, 169), alignItems: 'center', justifyContent: 'flex-end',
      fontWeight: 700, fontSize: clock.fontSize,
    }, time),
  ]);
}

async function bossContent(card: BossCard, onTransientFailure?: () => void) {
  const icon = await loadIcon(card.boss, onTransientFailure);
  const title = titleCase(card.boss);
  const time = formatTime(card.timeSeconds);
  const panel = box({
    flexShrink: 0, width: 260, height: 260, backgroundColor: '#1b1b20', border: '2px solid #43434a',
    alignItems: 'center', justifyContent: 'center', color: orange, fontSize: 160,
  }, bossIcon(title, icon, 208));

  const details = box({ flexDirection: 'column', gap: 12 }, [
    line(title, Math.min(52, Math.max(32, Math.floor(1560 / title.length))), '#ffff00'),
    line(card.displayName, 48, 'white'),
    line(time, Math.min(150, Math.floor(1200 / time.length)), 'white', 700),
    line('Rank #' + card.rank, 56, orange),
  ]);
  return box({ flexGrow: 1, alignItems: 'center', gap: 48 }, [panel, details]);
}

export async function renderCard(card: Card, onTransientFailure?: () => void) {
  const [geist, regular, bold, banner, content] = await Promise.all([
    ready ??= initialize(),
    asset('/fonts/RuneScape-Chat-07.ttf', onTransientFailure),
    asset('/fonts/RuneScape-Chat-Bold-07.ttf', onTransientFailure),
    'best' in card ? loadBanner(card.best.boss, onTransientFailure) : undefined,
    'best' in card ? undefined : bossContent(card, onTransientFailure),
  ]);
  const fonts = regular && bold ? [
    { name: 'RuneScape Chat', data: regular, weight: 400 as const },
    { name: 'RuneScape Chat', data: bold, weight: 700 as const },
  ] : [{ name: 'Geist', data: geist, weight: 400 as const }];
  const footer = box({ justifyContent: 'space-between', fontSize: 24, color: '#b4b4ba' }, [
    box({}, 'PB Tracker · osrspb.com'), box({}, 'Boss icons © Jagex'),
  ]);
  const frame = box({
    flexDirection: 'column', width: '100%', height: '100%', overflow: 'hidden',
    border: '6px solid ' + orange, padding: '0 48px 26px',
  }, [
    content,
    footer,
  ]);
  const root = 'best' in card ? await summaryContent(card, fonts, banner)
    : box({ width: '100%', height: '100%', padding: 18, backgroundColor: '#0c0c0e' }, frame);
  const svg = await satori(root, { width: 1200, height: 630, fonts });
  // Satori does not forward imageRendering on img. Use resvg's nearest-neighbour mode.
  const renderer = new Resvg(svg, { imageRendering: 1 });
  try {
    const image = renderer.render();
    try {
      return image.asPng().slice().buffer;
    } finally {
      image.free();
    }
  } finally {
    renderer.free();
  }
}
