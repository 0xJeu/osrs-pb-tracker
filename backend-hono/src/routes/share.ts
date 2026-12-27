import { Hono, type Handler } from 'hono';
import { cachePolicies, setSharedCache } from '../lib/cache.js';
import {
  playerSummary, canonicalUrl, cardUrl, missingHtml, shareHtml, validHighlight, type Card, type Pb,
} from '../lib/shareCard.js';
import { isTrackedBoss } from '../lib/trackedBosses.js';
import leaderboard from './leaderboard.js';
import playersRoute from './players.js';

const share = new Hono();

type Profile = { displayName: string; pbs: Pb[] };
type Board = { total: number; rows: { displayName: string; timeSeconds: number }[] };

async function readData<T>(response: Response, tags: string[]): Promise<T | undefined> {
  const header = response.headers.get('Vercel-Cache-Tag');
  if (header) tags.push(...header.split(','));
  if (response.status === 404) return;
  if (!response.ok) throw new Error('Share data lookup failed');
  return response.json();
}

async function profile(name: string, tags: string[]) {
  const response = await playersRoute.request('/' + encodeURIComponent(name));
  const data = await readData<Profile | { ambiguous: true }>(response, tags);
  if (data && 'pbs' in data) return data;
}

function preview(kind: 'player' | 'boss', png: boolean): Handler {
  return async c => {
    const url = new URL(c.req.url);
    const input = c.req.param(kind === 'player' ? 'name' : 'boss')!;
    if ([input, ...url.searchParams.getAll('highlight')].some(value => value.includes('\0'))) {
      return c.json({ error: 'Input contains a NUL byte' }, 400);
    }

    const tags: string[] = [];
    const requested = kind === 'boss' ? validHighlight(url.searchParams) : undefined;
    let card: Card | undefined;
    let highlight: string | undefined;
    let key = input.trim().toLowerCase();

    if (kind === 'player') {
      const player = await profile(input, tags);
      if (player) {
        key = player.displayName;
        card = playerSummary(key, player.pbs);
      }
    } else {
      if (requested && isTrackedBoss(key)) {
        const player = await profile(requested, tags);
        const pb = player?.pbs.find(row => row.boss.toLowerCase() === key);
        if (player && pb) {
          highlight = player.displayName;
          card = { ...pb, displayName: highlight };
        }
      }
      if (!card) {
        const response = await leaderboard.request('/' + encodeURIComponent(key) + '?limit=1&offset=0');
        const board = await readData<Board | []>(response, tags);
        if (board && !Array.isArray(board) && board.rows.length) {
          card = { ...board.rows[0], boss: key, rank: 1, total: board.total };
        }
      }
    }

    const path = '/' + kind + '/' + encodeURIComponent(key);
    const endpoint = '/api/share' + path + (png ? '/card.png' : '');
    const unversioned = canonicalUrl(endpoint, highlight);
    // Each v gets its own edge cache key. Sync purges the source tags, so fresh HTML
    // emits the new code. Stale or arbitrary codes cost a lookup and a cached 308, never a render.
    const canonical = png && card ? cardUrl(card, path, highlight) : unversioned;
    // Crawlers need the leader's metadata even when a shared PB no longer exists.
    const cleanHighlight = !png && requested &&
      url.searchParams.size === 1 && url.searchParams.get('highlight') === requested;
    const extraQuery = !cleanHighlight && url.search !== new URL(unversioned).search &&
      url.search !== new URL(canonical).search;
    if (extraQuery || (png && card && url.pathname !== endpoint)) {
      setSharedCache(c, cachePolicies.notFound, tags);
      if (!png) c.header('CDN-Cache-Control', 'no-store');
      return c.redirect(canonical, 308);
    }

    setSharedCache(c, card ? cachePolicies.publicData : cachePolicies.notFound, tags);
    if (!png) {
      c.header('CDN-Cache-Control', 'no-store');
      return card ? c.html(shareHtml(card, path, highlight)) : c.html(missingHtml, 404);
    }
    if (!card) return c.body(null, 404);
    const { renderCard } = await import('../lib/shareImage.js');
    let degraded = false;
    const bytes = await renderCard(card, () => { degraded = true; });
    if (degraded) setSharedCache(c, cachePolicies.degraded, tags);
    c.header('Content-Type', 'image/png');
    return c.body(bytes);
  };
}

share.get('/player/:name', preview('player', false));
share.get('/player/:name/card.png', preview('player', true));
share.get('/boss/:boss', preview('boss', false));
share.get('/boss/:boss/card.png', preview('boss', true));

export default share;
