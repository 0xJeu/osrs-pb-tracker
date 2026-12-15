# HTTP caching on www.osrspb.com

The repo-root `vercel.json` sets the frontend cache headers.

| Path | Cache-Control | Why |
| --- | --- | --- |
| `/assets/*` | `public, max-age=31536000, immutable` | Vite gives changed JS and CSS a new content hash. |
| `/banners/*` | `public, max-age=86400` | Banners use fixed, unhashed names. |
| HTML and SPA routes | `public, max-age=0, must-revalidate` | Keep Vercel's default so browsers pick up new asset URLs on deploy. |

Replacing a banner in place reaches repeat visitors within a day. For an immediate
update, rename the file and update `frontend/src/lib/bossBanners.ts`.

## Missing files

The SPA fallback excludes `/assets/` so a missing file returns a 404 instead of
`index.html`. Vercel sends the 404 with `public, max-age=31536000, immutable`.
Steph accepted this on 2026-12-14. A rollback or revert can restore a hashed URL,
but browsers may keep the cached 404 for up to a year.

Runbook — after a rollback or revert, if blank pages are reported, ship any frontend bundle change to force new hashes.

A missing file under `/banners/` falls through to `index.html`, which browsers
cache at that URL for one day. This behavior is accepted.

## /api/*

**Decision: no change.** [setSharedCache()](../../backend-hono/src/lib/cache.ts)
controls public reads across three layers.

- The backend edge caches successful reads for one day via `Vercel-CDN-Cache-Control`.
  Sync purges affected entries by `Vercel-Cache-Tag`.
- The website rewrite proxy cannot receive tag purges. Its `CDN-Cache-Control`
  allows 60 seconds of freshness and 300 seconds of stale-while-revalidate.
- Browsers receive `public, max-age=0, must-revalidate`.

Admin, clan and internal routes use `no-store`.

On 2026-12-14, repeat requests to `/api/stats` returned `x-vercel-cache: HIT`
on both www.osrspb.com and osrs-pb-tracker-backend.vercel.app.
Only backend edge misses after purge or expiry reach Neon, so repeated reads
track writes more closely than page views. Longer browser or proxy lifetimes
would keep leaderboards stale after sync without further reducing Neon egress.

Never set `Cache-Control` for `/api/*` in the frontend project's root `vercel.json`.
Change API caching only in `cache.ts`. See the [full API cache design](../superpowers/specs/2026-07-24-neon-compute-wake-reduction-design.md).

## Rollback

Revert both header entries and the SPA rewrite source in root `vercel.json`,
or use Vercel Instant Rollback on the frontend project. Browsers may retain
banners for up to a day. Immutable assets are content-addressed, so cached
copies remain valid for their URLs.

## Share cards and crawler previews

The root `vercel.json` checks the User-Agent after the API proxy rule. Two
rewrites send known crawlers (including Discordbot) on `/player/:name` and
`/boss/:boss` to the backend share routes, preserving the highlight query.
Human visitors still load the SPA. Player, boss and highlight previews use
title-only crawler HTML with an image and no description or site name.

Crawler HTML keeps the backend's tagged edge cache but sets
`CDN-Cache-Control: no-store` so the website proxy cannot serve that HTML
to humans at the same URL. The dedicated `/api/share/.../card.png` URLs
use public data caching at both layers. They inherit the player or leaderboard
cache tags so a sync purges stale cards at the backend edge.

Both image tags use `card.png?v=<code>` (or `card.png?highlight=<name>&v=<code>`).
The code is the first 10 hex digits of SHA-256 over the design version and
the fields drawn on the card, excluding leaderboard size. Bump
`CARD_DESIGN_VERSION` for any layout, font, colour or asset rule change.
Each code has its own edge cache key. After a sync purges the source tags,
fresh HTML advertises the updated code. Stale or arbitrary codes require a
data lookup on a cache miss and get a cached 308 to the current URL without
rendering. Unversioned PNG URLs still serve old links.

Each backend instance fetches RuneScape Chat fonts and boss icons from
`https://www.osrspb.com` and caches successes and failures. Missing assets
use Geist or a monogram. Player cards fetch the best PB's boss banner from
`/banners/*` on our own origin. PNG and JPEG are accepted. GIFs are skipped,
and failed fetches are cached per instance. The Signature card shows art
in a clipped upper-right box with its own dark backing for `Art © Jagex`.
Without a usable PNG or JPEG banner, the top area is plain with no credit.

To roll back, remove the two `has` rewrites from the root `vercel.json`.
Crawlers will get `index.html` again. The additive backend routes can stay.

For deployment, check the single backend function for `Geist-Regular.ttf`,
`yoga.wasm` and `resvg.wasm` under `node_modules/@vercel/og/dist/`, plus
`node_modules/harfbuzzjs/hb.wasm`. Satori loads HarfBuzz dynamically, so
the backend function includes that file explicitly.
