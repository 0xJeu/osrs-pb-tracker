import { Hono } from 'hono';
import { cors } from 'hono/cors';
import portal from './routes/portal.js';
import clanRoute from './routes/clan.js';
import adminClansRoute from './routes/admin-clans.js';
import internalRoute from './routes/internal.js';
import adminRecoveryRoute from './routes/admin-recovery.js';
import bossesRoute from './routes/bosses.js';
import feedbackRoute from './routes/feedback.js';
import leaderboardRoute from './routes/leaderboard.js';
import leaderboardOverviewRoute from './routes/leaderboard-overview.js';
import playersRoute from './routes/players.js';
import recentSyncsRoute from './routes/recent-syncs.js';
import searchRoute from './routes/search.js';
import shareRoute from './routes/share.js';
import statsRoute from './routes/stats.js';
import syncRoute from './routes/sync.js';

export const app = new Hono();

function isClanRoute(path: string) {
  return path.startsWith('/api/portal/') || path.startsWith('/api/clan/') || path.startsWith('/api/internal/') ||
    path.startsWith('/api/admin/recovery/clans');
}

const apiSecurityHeaders = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
};

app.use('/api/*', async (c, next) => {
  await next();
  const headers = c.res.headers;
  for (const [name, value] of Object.entries(apiSecurityHeaders)) {
    if (!headers.has(name)) headers.set(name, value);
  }
});

const publicCors = cors();
app.use('/api/*', (c, next) => {
  const path = c.req.path;
  if (isClanRoute(path)) {
    c.header('Cache-Control', 'no-store');
    return next();
  }
  return path.startsWith('/api/admin/') ? next() : publicCors(c, next);
});

app.route('/api/portal', portal);
app.route('/api/clan/v1', clanRoute);
app.route('/api/admin/recovery/clans', adminClansRoute);
app.route('/api/internal', internalRoute);

app.route('/api/admin/recovery', adminRecoveryRoute);
app.route('/api/bosses', bossesRoute);
app.route('/api/feedback', feedbackRoute);
app.route('/api/leaderboard', leaderboardRoute);
app.route('/api/leaderboard-overview', leaderboardOverviewRoute);
app.route('/api/players', playersRoute);
app.route('/api/recent-syncs', recentSyncsRoute);
app.route('/api/search', searchRoute);
app.route('/api/share', shareRoute);
app.route('/api/stats', statsRoute);
app.route('/api/sync', syncRoute);

app.onError((err, c) => {
  if (isClanRoute(c.req.path)) {
    console.error('Clan request failed');
    return c.json({ error: 'Internal error', code: 'INTERNAL_ERROR' }, 500);
  }
  console.error('Unhandled error', err);
  return c.json({ error: 'Internal error' }, 500);
});
