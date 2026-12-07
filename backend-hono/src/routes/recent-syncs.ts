import { count, desc, eq, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import { db } from '../db/client.js';
import { personalBests, players } from '../db/schema.js';
import { cachePolicies, cacheTags, setSharedCache } from '../lib/cache.js';

const recentSyncs = new Hono();

function parseLimit(value: string | undefined) {
  if (!value) return 10;

  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return 10;

  return Math.min(Math.floor(parsed), 25);
}

recentSyncs.get('/', async (c) => {
  const limit = parseLimit(c.req.query('limit'));
  const lastActivity = sql<string>`GREATEST(${players.updatedAt}, MAX(${personalBests.updatedAt}))`;
  const rows = await db
    .select({
      id: players.id,
      displayName: players.displayName,
      updatedAt: lastActivity,
      pbCount: count(personalBests.id),
    })
    .from(players)
    .leftJoin(personalBests, eq(personalBests.playerId, players.id))
    .groupBy(players.id, players.displayName, players.updatedAt)
    .orderBy(desc(lastActivity), desc(players.id))
    .limit(limit);

  setSharedCache(c, cachePolicies.publicData, [cacheTags.recentSyncs]);
  return c.json(
    rows.map((row) => ({
      id: row.id,
      displayName: row.displayName,
      updatedAt: new Date(row.updatedAt).toISOString(),
      pbCount: Number(row.pbCount),
    }))
  );
});

export default recentSyncs;
