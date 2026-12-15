import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { initWasm, Resvg } from '@resvg/resvg-wasm';
import satori, { init, type Font } from 'satori/standalone';
import { bossBanner, bossFamily, formatTime, origin, resolveBossSlug, titleCase, type BossCard, type Card, type Summary } from './shareCard.js';

const assets = new Map<string, Promise<ArrayBuffer | undefined>>();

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
  } catch {
    // Network errors and timeouts use the same fallback as a missing file.
  }
  console.warn(path);
}

function asset(path: string) {
  if (!assets.has(path)) assets.set(path, fetchAsset(path));
  return assets.get(path)!;
}

export function loadIcon(boss: string) {
  const slug = resolveBossSlug(boss);
  if (slug) return asset('/boss-icons/' + encodeURIComponent(slug) + '.png');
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

export async function loadBanner(boss: string) {
  const path = bossBanner(boss);
  if (!path || path.endsWith('.gif')) return;
  const data = await asset(path);
  if (data) {
    const type = path.endsWith('.jpg') ? 'image/jpeg' : 'image/png';
    return 'data:' + type + ';base64,' + Buffer.from(data).toString('base64');
  }
}

function stat(value: string, label: string) {
  return box({
    flexDirection: 'column', backgroundColor: 'rgba(255,152,31,.14)',
    border: '3px solid ' + orange, padding: '16px 30px',
  }, [
    box({ fontSize: 72, fontWeight: 700, lineHeight: 1 }, value),
    box({ fontSize: 34, color: '#ffcf8a' }, label),
  ]);
}

async function summaryContent(card: Summary, fonts: Font[], banner?: string) {
  const { displayName, best, count, top25 } = card;
  // Measure unconstrained with the active font, including when Geist is used.
  const nameStyle = { fontSize: 132, fontWeight: 700, lineHeight: 1, whiteSpace: 'nowrap' };
  let width = 0;
  await satori(box(nameStyle, displayName), {
    fonts, height: 132, embedFont: false, onNodeDetected: node => { width = node.width; },
  });
  const fontSize = Math.max(72, Math.floor(132 * Math.min(1, 1072 / width)));
  const layer = { position: 'absolute', width: 1200, height: 630 };
  return box({ width: 1200, height: 630, backgroundColor: '#0c0c0e', color: 'white' }, [
    banner && { type: 'img', props: { src: banner, style: { ...layer, objectFit: 'cover' } } },
    box({
      ...layer,
      backgroundImage: 'linear-gradient(90deg, rgba(12,12,14,.97) 0%, rgba(12,12,14,.9) 48%, rgba(12,12,14,.35) 100%)',
    }, null),
    box({ position: 'absolute', left: 64, top: 56, right: 64, bottom: 48, flexDirection: 'column' }, [
      box({ fontSize: 40, color: orange, letterSpacing: 2 }, 'OSRS PB TRACKER'),
      box({ ...nameStyle, fontSize, color: '#ffff00', marginTop: 10 }, displayName),
      box({ fontSize: 52, marginTop: 22, whiteSpace: 'nowrap', gap: 12 }, [
        box({ flexShrink: 0 }, 'Best:'),
        box({ flexShrink: 0, color: orange }, '#' + best.rank),
        box({ flexShrink: 1, overflow: 'hidden', textOverflow: 'ellipsis' }, bossFamily(best.boss)),
      ]),
      box({ flex: 1 }, null),
      box({ gap: 28 }, [
        stat(String(count), 'PBs'), stat(String(top25), 'Top 25'), stat('#' + best.rank, 'Best rank'),
      ]),
    ]),
    box({ position: 'absolute', bottom: 24, right: 24, fontSize: 22, color: '#b4b4ba' }, 'Art © Jagex'),
  ]);
}

async function bossContent(card: BossCard) {
  const icon = await loadIcon(card.boss);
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

export async function renderCard(card: Card) {
  const [geist, regular, bold, banner, content] = await Promise.all([
    ready ??= initialize(),
    asset('/fonts/RuneScape-Chat-07.ttf'),
    asset('/fonts/RuneScape-Chat-Bold-07.ttf'),
    'best' in card ? loadBanner(card.best.boss) : undefined,
    'best' in card ? undefined : bossContent(card),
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
