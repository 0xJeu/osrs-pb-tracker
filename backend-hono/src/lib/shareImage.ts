import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { initWasm, Resvg } from '@resvg/resvg-wasm';
import satori, { init } from 'satori/standalone';
import { formatTime, origin, resolveBossSlug, titleCase, type Card } from './shareCard.js';

const assets = new Map<string, Promise<ArrayBuffer | undefined>>();

async function fetchAsset(path: string) {
  try {
    const response = await fetch(origin + path, {
      headers: { 'User-Agent': 'osrs-pb-tracker-share-card (+https://www.osrspb.com)' },
      signal: AbortSignal.timeout(2000),
    });
    const type = path.endsWith('.png') ? 'image/png' : 'font/ttf';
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

export async function renderCard(card: Card) {
  const [geist, regular, bold, icon] = await Promise.all([
    ready ??= initialize(),
    asset('/fonts/RuneScape-Chat-07.ttf'),
    asset('/fonts/RuneScape-Chat-Bold-07.ttf'),
    loadIcon(card.boss),
  ]);
  const fonts = regular && bold ? [
    { name: 'RuneScape Chat', data: regular, weight: 400 as const },
    { name: 'RuneScape Chat', data: bold, weight: 700 as const },
  ] : [{ name: 'Geist', data: geist, weight: 400 as const }];
  const title = titleCase(card.boss);
  const time = formatTime(card.timeSeconds);
  const panel = box({
    width: 260, height: 260, backgroundColor: '#1b1b20', border: '2px solid #43434a',
    alignItems: 'center', justifyContent: 'center', color: orange, fontSize: 160,
  }, icon ? {
    type: 'img',
    props: {
      width: 208, height: 208, style: { imageRendering: 'pixelated', objectFit: 'contain' },
      src: 'data:image/png;base64,' + Buffer.from(icon).toString('base64'),
    },
  } : title.charAt(0));

  const details = box({ flexDirection: 'column', gap: 12 }, [
    line(title, Math.min(52, Math.max(32, Math.floor(1560 / title.length))), '#ffff00'),
    line(card.displayName, 48, 'white'),
    line(time, Math.min(150, Math.floor(1200 / time.length)), 'white', 700),
    line('Rank #' + card.rank, 56, orange),
  ]);
  const footer = box({ justifyContent: 'space-between', fontSize: 24, color: '#b4b4ba' }, [
    box({}, 'PB Tracker · osrspb.com'), box({}, 'Boss icons © Jagex'),
  ]);
  const frame = box({
    flexDirection: 'column', width: '100%', height: '100%', overflow: 'hidden',
    border: '6px solid ' + orange, padding: '0 48px 26px',
  }, [
    box({ flexGrow: 1, alignItems: 'center', gap: 48 }, [panel, details]),
    footer,
  ]);
  const root = box({ width: '100%', height: '100%', padding: 18, backgroundColor: '#0c0c0e' }, frame);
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
