# HTTP caching on www.osrspb.com

The repo-root `vercel.json` sets the frontend cache headers.

| Path | Cache-Control | Why |
| --- | --- | --- |
| `/assets/*` | `public, max-age=31536000, immutable` | Vite gives changed JS and CSS a new content hash. |
| `/banners/*` | `public, max-age=86400` | Banners use fixed, unhashed names. |
| HTML and SPA routes | `public, max-age=0, must-revalidate` | Keep Vercel's default so browsers pick up new asset URLs on deploy. |

Replacing a banner in place reaches repeat visitors within a day. For an immediate
update, rename the file and update `frontend/src/lib/bossBanners.ts`.

The SPA fallback excludes `/assets/` so missing files return a 404 instead of
`index.html`. A rollback or revert can bring a hashed URL back, and cached HTML
at that URL would prevent the script or stylesheet from loading.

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
