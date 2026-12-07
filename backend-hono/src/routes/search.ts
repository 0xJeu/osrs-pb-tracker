import { asc, eq, like, or } from 'drizzle-orm';
import { Hono } from 'hono';
import { db } from '../db/client.js';
import { personalBests, playerNameHistory, players } from '../db/schema.js';
import { bossSearchAliasTarget } from '../lib/bossAliases.js';
import { cachePolicies, cacheTags, setSharedCache } from '../lib/cache.js';
import { isTrackedBoss } from '../lib/trackedBosses.js';

const search = new Hono();

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

search.get('/', async (c) => {
  const q = (c.req.query('q') ?? '').toLowerCase().trim();
  if (q.includes('\u0000')) {
    return c.json({ error: 'Query contains a NUL byte' }, 400);
  }
  if (q.length < 2) {
    setSharedCache(c, cachePolicies.publicData, [cacheTags.search]);
    return c.json([]);
  }

  const rows = await db
    .select({ displayName: players.displayName })
    .from(players)
    .where(like(players.displayNameLower, `%${escapeLike(q)}%`))
    .orderBy(players.displayNameLower)
    .limit(10);

  setSharedCache(c, cachePolicies.publicData, [cacheTags.search]);
  return c.json(rows.map((row) => row.displayName));
});

search.get('/all', async (c) => {
  const q = (c.req.query('q') ?? '').toLowerCase().trim();
  if (q.includes('\u0000')) {
    return c.json({ error: 'Query contains a NUL byte' }, 400);
  }
  if (!q) {
    setSharedCache(c, cachePolicies.publicData, [cacheTags.search]);
    return c.json([]);
  }
  const bossAliasTarget = bossSearchAliasTarget(q);

  const [currentPlayers, historicPlayers, bosses] = await Promise.all([
    db
      .select({ value: players.displayName })
      .from(players)
      .where(like(players.displayNameLower, `%${escapeLike(q)}%`))
      .orderBy(asc(players.displayNameLower))
      .limit(8),
    db
      .select({ value: players.displayName })
      .from(playerNameHistory)
      .innerJoin(players, eq(players.id, playerNameHistory.playerId))
      .where(like(playerNameHistory.displayNameLower, `%${escapeLike(q)}%`))
      .orderBy(asc(players.displayNameLower))
      .limit(8),
    db
      .selectDistinct({ value: personalBests.boss })
      .from(personalBests)
      .where(bossAliasTarget
        ? or(like(personalBests.boss, `%${escapeLike(q)}%`), like(personalBests.boss, `%${escapeLike(bossAliasTarget)}%`))
        : like(personalBests.boss, `%${escapeLike(q)}%`))
      .orderBy(asc(personalBests.boss))
      // Over-fetch before applying the legacy-row allowlist below, while
      // keeping broad one-character searches bounded.
      .limit(64),
  ]);

  const playerValues = Array.from(new Set([...currentPlayers, ...historicPlayers].map((row) => row.value))).slice(0, 8);
  const bossValues = bosses.filter(({ value }) => isTrackedBoss(value)).slice(0, 8);
  setSharedCache(c, cachePolicies.publicData, [cacheTags.search]);
  return c.json([
    ...playerValues.map((value) => ({ type: 'player' as const, value })),
    ...bossValues.map(({ value }) => ({ type: 'boss' as const, value })),
  ]);
});

export default search;
