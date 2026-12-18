import { and, eq, inArray, isNull, lt, sql } from 'drizzle-orm';
import { Hono } from 'hono';
import {
  beginNegativeCacheFill, invalidateNegativeCache, publishNegativeCache, readCachedSyncDenial,
  type CachedSyncDenial,
} from '../lib/negativeCache.js';
import { db } from '../db/client.js';
import { personalBests, playerInstallCredentials, players, syncAttempts } from '../db/schema.js';
import {
  bossCacheTag,
  cacheTags,
  invalidateSharedCache,
  playerIdCacheTag,
  playerNameCacheTag,
  profileBossBucketCacheTag,
  profileBossExactCacheTag,
} from '../lib/cache.js';
import { hashSecret } from '../lib/secret.js';
import { isSharedRateLimited } from '../lib/sharedRateLimit.js';
import {
  captureInstallRecoveryCandidate,
  RecoveryCandidateLimitError,
} from '../lib/installRecovery.js';
import {
  buildSyncReplayKey,
  invalidatePlayerSyncReplay,
  getSuccessfulSyncReplay,
  noteSuccessfulSyncReplay,
  rememberSuccessfulSync,
} from '../lib/syncReplay.js';
import { normalizePbEntries } from '../lib/trackedBosses.js';
import { parsePluginSkipped, recordPbRejections } from '../lib/pbRejections.js';
import { recordUntrackedKeys } from '../lib/untrackedKeys.js';
import { getPublicReadModelConfig } from '../lib/public-read-model/config.js';
import { publishPublicSnapshot } from '../lib/public-read-model/service.js';
import { commitClanSync } from '../lib/clanSync.js';
import { scheduleClanDrain } from '../lib/clanDelivery.js';

const sync = new Hono<{ Variables: { pendingWebhook: boolean } }>();
sync.use('*', async (c, next) => {
  await next();
  if (c.get('pendingWebhook')) scheduleClanDrain(new Date());
});

interface SyncBody {
  clanCode?: unknown;
  legacyClanUrl?: unknown;
  accountHash?: unknown;
  displayName?: unknown;
  installSecret?: unknown;
  pbs?: unknown;
  // Optional: other timed activities, used for key names only. Times are never stored.
  rawPbs?: unknown;
  preciseTiming?: unknown;
  // Optional: PBs the plugin's own guards refused to send, for diagnostics.
  skipped?: unknown;
}

type SyncAttemptOutcome = 'accepted' | 'install_secret_mismatch';

const SYNC_ATTEMPT_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
const SYNC_ATTEMPT_CLEANUP_INTERVAL = 100;

export async function pruneExpiredSyncAttempts(latestAttemptId: number) {
  if (latestAttemptId % SYNC_ATTEMPT_CLEANUP_INTERVAL !== 0) {
    return;
  }

  try {
    await db
      .delete(syncAttempts)
      .where(lt(syncAttempts.createdAt, new Date(Date.now() - SYNC_ATTEMPT_RETENTION_MS)));
  } catch (error) {
    // Retention is deliberately opportunistic. A cleanup problem should be
    // visible in logs but must not change the result of a player's sync.
    console.error('Failed to prune expired sync attempts', {
      error: error instanceof Error ? error.message : 'unknown error',
    });
  }
}

async function recordSyncAttempt(values: {
  playerId: number;
  outcome: SyncAttemptOutcome;
  httpStatus: number;
  receivedCount: number;
  eligibleCount?: number;
  updatedCount?: number;
  recoveryCandidateId?: number;
}) {
  try {
    const [attempt] = await db
      .insert(syncAttempts)
      .values({
        ...values,
        eligibleCount: values.eligibleCount ?? null,
        updatedCount: values.updatedCount ?? null,
        recoveryCandidateId: values.recoveryCandidateId ?? null,
        createdAt: new Date(),
      })
      .returning({ id: syncAttempts.id });
    await pruneExpiredSyncAttempts(attempt.id);
    return attempt.id;
  } catch (error) {
    // Observability must never become a new failure mode for PB syncing. Keep
    // this credential-free so the fallback Vercel log is safe to retain.
    console.error('Failed to record sync attempt', {
      playerId: values.playerId,
      outcome: values.outcome,
      error: error instanceof Error ? error.message : 'unknown error',
    });
    return null;
  }
}

async function resolvePlayer(accountHash: string, displayName: string, secretHash: string, eligibleCount: number) {
  const displayNameLower = displayName.toLowerCase();
  const existingRows = await db
    .select({
      id: players.id,
      displayName: players.displayName,
      displayNameLower: players.displayNameLower,
      installSecretHash: players.installSecretHash,
    })
    .from(players)
    .where(eq(players.accountHash, accountHash))
    .limit(1);
  const existing = existingRows[0];

  if (!existing) {
    if (eligibleCount === 0) return null;
    // The account row and its first authorized install are claimed in one
    // transaction. If two first-ever syncs race, only the secret that won the
    // account insert is seeded; the loser is handled as an unknown candidate.
    const [insertedRows, , claimedRows] = await db.$client.transaction((txn) => [
      txn(
        `INSERT INTO players
           (account_hash, display_name, display_name_lower, install_secret_hash, updated_at)
         VALUES ($1, $2, $3, $4, NOW())
         ON CONFLICT (account_hash) DO NOTHING
         RETURNING id`,
        [accountHash, displayName, displayNameLower, secretHash]
      ),
      txn(
        `INSERT INTO player_install_credentials
           (player_id, secret_hash, status, source, first_seen_at, last_seen_at, authorized_at)
         SELECT id, $2, 'active', 'initial_sync', NOW(), NOW(), NOW()
         FROM players
         WHERE account_hash = $1 AND install_secret_hash = $2
         ON CONFLICT (player_id, secret_hash) DO NOTHING`,
        [accountHash, secretHash]
      ),
      txn(
        `SELECT player.id, player.display_name, player.display_name_lower,
                player.install_secret_hash,
                EXISTS (
                  SELECT 1 FROM player_install_credentials AS credential
                  WHERE credential.player_id = player.id
                    AND credential.secret_hash = $2
                    AND credential.status = 'active'
                ) AS authorized
         FROM players AS player
         WHERE player.account_hash = $1
         LIMIT 1`,
        [accountHash, secretHash]
      ),
    ]);
    const claimed = claimedRows[0];
    if (!claimed) {
      throw new Error('Unable to resolve player after initial install claim.');
    }
    if (!Boolean(claimed.authorized)) {
      return {
        playerId: Number(claimed.id),
        authorized: false,
        metadataChanged: false,
        created: false,
        bindingStatus: null as 'active' | 'revoked' | null,
        incumbentSecretHash: String(claimed.install_secret_hash),
        namesToInvalidate: [] as string[],
      };
    }
    return {
      playerId: Number(claimed.id),
      authorized: true,
      metadataChanged: true,
      created: insertedRows.length > 0,
      bindingStatus: 'active' as const,
      incumbentSecretHash: null,
      namesToInvalidate: [displayNameLower],
    };
  }

  let incumbentSecretHash = existing.installSecretHash;
  if (!incumbentSecretHash) {
    const [claimed] = await db
      .update(players)
      .set({ installSecretHash: secretHash })
      .where(and(eq(players.id, existing.id), isNull(players.installSecretHash)))
      .returning({ installSecretHash: players.installSecretHash });
    incumbentSecretHash = claimed?.installSecretHash ?? null;
    if (!incumbentSecretHash) {
      const [current] = await db
        .select({ installSecretHash: players.installSecretHash })
        .from(players)
        .where(eq(players.id, existing.id))
        .limit(1);
      incumbentSecretHash = current?.installSecretHash ?? null;
    }
  }

  // Seed the legacy binding lazily as well as through the migration. This
  // makes rolling deploys safe if a player row appears between the migration's
  // data copy and the new code becoming active. ON CONFLICT deliberately does
  // not reactivate a credential an operator explicitly revoked.
  if (incumbentSecretHash) {
    const now = new Date();
    await db
      .insert(playerInstallCredentials)
      .values({
        playerId: existing.id,
        secretHash: incumbentSecretHash,
        status: 'active',
        source: 'legacy',
        firstSeenAt: now,
        lastSeenAt: now,
        authorizedAt: now,
      })
      .onConflictDoNothing({
        target: [playerInstallCredentials.playerId, playerInstallCredentials.secretHash],
      });
  }

  const [installBinding] = await db
    .select({ id: playerInstallCredentials.id, status: playerInstallCredentials.status })
    .from(playerInstallCredentials)
    .where(
      and(
        eq(playerInstallCredentials.playerId, existing.id),
        eq(playerInstallCredentials.secretHash, secretHash)
      )
    )
    .limit(1);

  if (!installBinding || installBinding.status !== 'active') {
    return {
      playerId: existing.id,
      authorized: false,
      metadataChanged: false,
      created: false,
      bindingStatus:
        installBinding?.status === 'revoked' ? 'revoked' as const : null,
      incumbentSecretHash,
      namesToInvalidate: [] as string[],
    };
  }

  return {
    playerId: existing.id,
    authorized: true,
    metadataChanged: existing.displayName !== displayName,
    created: false,
    bindingStatus: 'active' as const,
    incumbentSecretHash,
    namesToInvalidate:
      existing.displayName === displayName
        ? [] as string[]
        : [existing.displayNameLower, displayNameLower],
  };
}

export async function isSuccessfulSyncReplayAuthorized(values: {
  accountHash: string;
  playerId: number;
  secretHash: string;
}) {
  // Replay is only an optimization. The database credential binding remains
  // authoritative, so take the same player-first lock used by revoke and
  // reactivate before accepting a cached success. Two statements are
  // intentional: after waiting for the player lock, READ COMMITTED gives the
  // credential query a fresh snapshot that includes the completed operator
  // action. Holding the player lock also prevents every credential lifecycle
  // action from racing the fresh credential-status read before this
  // transaction commits, so the second query deliberately needs no row lock.
  const [playerRows, credentialRows] = await db.$client.transaction((txn) => [
    txn(
      `SELECT id
       FROM players
       WHERE id = $1 AND account_hash = $2
       FOR SHARE`,
      [values.playerId, values.accountHash]
    ),
    txn(
      `SELECT id
       FROM player_install_credentials
       WHERE player_id = $1 AND secret_hash = $2 AND status = 'active'`,
      [values.playerId, values.secretHash]
    ),
  ]);
  return playerRows.length === 1 && credentialRows.length === 1;
}

export async function commitExistingAuthorizedSync(values: {
  playerId: number;
  secretHash: string;
  displayName: string;
  displayNameLower: string;
  pbsByBoss: Map<string, number>;
}) {
  const payload = JSON.stringify(Object.fromEntries(values.pbsByBoss));
  const [lockedRows, , renamedRows, , changedRows] = await db.$client.transaction((txn) => [
    txn(
      `SELECT player.id
       FROM players AS player
       JOIN player_install_credentials AS credential
         ON credential.player_id = player.id
        AND credential.secret_hash = $2
        AND credential.status = 'active'
       WHERE player.id = $1
       FOR UPDATE OF player, credential`,
      [values.playerId, values.secretHash]
    ),
    txn(
      `INSERT INTO player_name_history
         (player_id, display_name, display_name_lower, created_at)
       SELECT player.id, player.display_name, player.display_name_lower, NOW()
       FROM players AS player
       JOIN player_install_credentials AS credential
         ON credential.player_id = player.id
        AND credential.secret_hash = $2
        AND credential.status = 'active'
       WHERE player.id = $1 AND player.display_name <> $3
       ON CONFLICT DO NOTHING`,
      [values.playerId, values.secretHash, values.displayName]
    ),
    txn(
      `WITH current AS MATERIALIZED (
         SELECT player.id, player.display_name, player.display_name_lower
         FROM players AS player
         JOIN player_install_credentials AS credential
           ON credential.player_id = player.id
          AND credential.secret_hash = $2
          AND credential.status = 'active'
         WHERE player.id = $1 AND player.display_name <> $3
       )
       UPDATE players
       SET display_name = $3, display_name_lower = $4, updated_at = NOW()
       FROM current
       WHERE players.id = current.id
       RETURNING current.display_name AS old_name, current.display_name_lower AS old_display_name_lower`,
      [values.playerId, values.secretHash, values.displayName, values.displayNameLower]
    ),
    txn(
      `UPDATE player_install_credentials
       SET last_seen_at = NOW()
       WHERE player_id = $1 AND secret_hash = $2 AND status = 'active'`,
      [values.playerId, values.secretHash]
    ),
    txn(
      `WITH incoming AS (
         SELECT key AS boss, value::real AS time_seconds
         FROM jsonb_each_text($3::jsonb)
       ), authorized AS (
         SELECT player.id
         FROM players AS player
         JOIN player_install_credentials AS credential
           ON credential.player_id = player.id
          AND credential.secret_hash = $2
          AND credential.status = 'active'
         WHERE player.id = $1
       )
       INSERT INTO personal_bests (player_id, boss, time_seconds, updated_at)
       SELECT authorized.id, incoming.boss, incoming.time_seconds, NOW()
       FROM authorized CROSS JOIN incoming
       ON CONFLICT (player_id, boss) DO UPDATE
         SET time_seconds = EXCLUDED.time_seconds, updated_at = EXCLUDED.updated_at
         WHERE EXCLUDED.time_seconds < personal_bests.time_seconds
       RETURNING boss, (xmax = 0) AS inserted`,
      [values.playerId, values.secretHash, payload]
    ),
  ]);

  return {
    authorized: lockedRows.length > 0,
    previousName: renamedRows.length ? String(renamedRows[0].old_name) : null,
    metadataChanged: renamedRows.length > 0,
    namesToInvalidate:
      renamedRows.length === 0
        ? [] as string[]
        : [String(renamedRows[0].old_display_name_lower), values.displayNameLower],
    insertedBosses: [
      ...new Set(changedRows.filter((row) => Boolean(row.inserted)).map((row) => String(row.boss))),
    ],
    improvedBosses: [
      ...new Set(changedRows.filter((row) => !Boolean(row.inserted)).map((row) => String(row.boss))),
    ],
  };
}

// Invariant: `updated_at` must only move on insert or a strictly faster time.
// The frontend's "Recorded" column reads this column directly, so an equal
// or slower resync must leave the existing row (including its timestamp)
// completely untouched - see sync.test.ts's "only overwrites a PB when the
// new time is faster" test, which locks this in.
export async function upsertPbs(playerId: number, pbsByBoss: Map<string, number>) {
  if (pbsByBoss.size === 0) {
    return { insertedBosses: [] as string[], improvedBosses: [] as string[] };
  }

  const updatedAt = new Date();
  const changed = await db
    .insert(personalBests)
    .values(
      Array.from(pbsByBoss, ([boss, timeSeconds]) => ({
        playerId,
        boss,
        timeSeconds,
        updatedAt,
      }))
    )
    .onConflictDoUpdate({
      target: [personalBests.playerId, personalBests.boss],
      set: { timeSeconds: sql`excluded.time_seconds`, updatedAt },
      setWhere: sql`excluded.time_seconds < ${personalBests.timeSeconds}`,
    })
    .returning({
      boss: personalBests.boss,
      // xmax is a Postgres system column: 0 if this row was inserted by the
      // current command, non-zero if an existing row was updated instead.
      // Used to tell "brand-new boss" apart from "existing PB improved" so
      // the caller can invalidate the global stats cache only on the former.
      inserted: sql<boolean>`xmax = 0`,
    });

  const insertedBosses = new Set<string>();
  const improvedBosses = new Set<string>();
  for (const row of changed) {
    (row.inserted ? insertedBosses : improvedBosses).add(row.boss);
  }

  return {
    insertedBosses: [...insertedBosses],
    improvedBosses: [...improvedBosses],
  };
}

// Must run before upsertPbs's insert, not after - see the race analysis in
// this task's code review. Checking existence before this sync's own write
// (rather than counting rows after) means a genuine race between two
// concurrent first-ever syncers for the same boss key both correctly see
// "didn't exist yet" and both invalidate (a harmless duplicate purge) -
// instead of the previous shape, where both could see "already exists"
// (each other's just-committed row) and NEITHER would invalidate, silently
// missing a truly new boss until the CDN entry's TTL naturally expires.
async function findAlreadyKnownBosses(bossKeys: readonly string[]): Promise<Set<string>> {
  if (bossKeys.length === 0) {
    return new Set();
  }

  const rows = await db
    .selectDistinct({ boss: personalBests.boss })
    .from(personalBests)
    .where(inArray(personalBests.boss, bossKeys));

  return new Set(rows.map((row) => row.boss));
}

const MAX_ACCOUNT_HASH_LENGTH = 64;
const MAX_DISPLAY_NAME_LENGTH = 64;
const MAX_PB_KEYS = 500;
const MAX_VARIANT_WARNINGS = 5;

sync.post('/', async (c) => {
  const body = (await c.req.json().catch(() => null)) as SyncBody | null;
  const accountHash = body?.accountHash;
  // RuneLite's Player.getName() can carry chat icon tags (<img=N>) and NBSPs; store the plain RSN.
  const displayName = typeof body?.displayName === 'string'
    ? body.displayName.replace(/<[^>]*>/g, '').replace(/\u00a0/g, ' ').trim()
    : body?.displayName;
  const installSecret = body?.installSecret;
  const pbs = body?.pbs;

  if (!accountHash || typeof accountHash !== 'string') {
    return c.json({ error: 'accountHash is required' }, 400);
  }
  if (!displayName || typeof displayName !== 'string') {
    return c.json({ error: 'displayName is required' }, 400);
  }
  if (!installSecret || typeof installSecret !== 'string' || installSecret.length < 16) {
    return c.json({ error: 'installSecret is required (min 16 chars)' }, 400);
  }
  if (!pbs || typeof pbs !== 'object' || Array.isArray(pbs)) {
    return c.json({ error: 'pbs must be an object of { bossName: seconds }' }, 400);
  }

  if (accountHash.length > MAX_ACCOUNT_HASH_LENGTH || accountHash.includes('\u0000')) {
    return c.json({ error: `accountHash must be at most ${MAX_ACCOUNT_HASH_LENGTH} characters and contain no NUL bytes` }, 400);
  }
  if (displayName.length > MAX_DISPLAY_NAME_LENGTH || displayName.includes('\u0000')) {
    return c.json({ error: `displayName must be at most ${MAX_DISPLAY_NAME_LENGTH} characters and contain no NUL bytes` }, 400);
  }
  if (Object.keys(pbs).length > MAX_PB_KEYS) {
    return c.json({ error: `pbs must contain at most ${MAX_PB_KEYS} keys` }, 400);
  }
  const rawPbs = body?.rawPbs && typeof body.rawPbs === 'object' && !Array.isArray(body.rawPbs)
    ? body.rawPbs as Record<string, unknown>
    : null;
  if (rawPbs && Object.keys(rawPbs).length > MAX_PB_KEYS) {
    return c.json({ error: `rawPbs must contain at most ${MAX_PB_KEYS} keys` }, 400);
  }
  const preciseTiming = typeof body?.preciseTiming === 'boolean' ? body.preciseTiming : null;

  const platformIdentity = c.req.header('x-vercel-forwarded-for')?.split(',')[0]?.trim();
  const localIdentity = c.req.header('x-forwarded-for')?.split(',')[0]?.trim();
  const clientIp = platformIdentity || localIdentity || null;
  const secretHash = hashSecret(installSecret);
  const entries = Object.entries(pbs as Record<string, unknown>);
  const { pbsByBoss, untrackedVariants, belowFloor, untracked } = normalizePbEntries(entries);
  const rawUntracked = rawPbs ? normalizePbEntries(Object.entries(rawPbs)).untracked : new Map<string, number>();
  const rejections = [
    ...belowFloor.map((b) => ({ ...b, reason: 'below_floor', source: 'backend' as const })),
    ...parsePluginSkipped(body?.skipped),
  ];
  for (const boss of untrackedVariants.slice(0, MAX_VARIANT_WARNINGS)) {
    console.warn('Dropped untracked variant of a tracked boss', { displayName, boss });
  }

  const replayKey = buildSyncReplayKey({
    accountHash,
    displayName,
    secretHash,
    // Skipped-only syncs must not replay as a no-op of an earlier one.
    entries: [...entries, ...rejections.map((r): [string, unknown] => [`rejected:${r.source}:${r.reason}:${r.boss}`, r.timeSeconds])],
    clanCode: body?.clanCode,
    legacyClanUrl: body?.legacyClanUrl,
  });
  const cachedDenial = await readCachedSyncDenial(replayKey);
  if (cachedDenial) {
    if (clientIp && await isSharedRateLimited(`sync-ip:${clientIp}`, undefined, 120)) {
      return c.json({ error: 'Too many sync requests from this network, slow down.', syncAttemptId: null }, 429);
    }
    if (await isSharedRateLimited(`sync:${accountHash}:${secretHash}`)) {
      return c.json({ error: 'Too many sync requests for this account, slow down.', syncAttemptId: null }, 429);
    }
    return c.json(cachedDenial, 409);
  }
  const replay = await getSuccessfulSyncReplay(replayKey);

  if (replay && await isSuccessfulSyncReplayAuthorized({
    accountHash,
    playerId: replay.playerId,
    secretHash,
  })) {
    noteSuccessfulSyncReplay();
    return c.json({
      ok: true,
      playerId: replay.playerId,
      received: replay.received,
      updated: 0,
      syncAttemptId: null,
      deduplicated: true,
    });
  }

  if (clientIp && await isSharedRateLimited(`sync-ip:${clientIp}`, undefined, 120)) {
    return c.json({ error: 'Too many sync requests from this network, slow down.', syncAttemptId: null }, 429);
  }

  if (await isSharedRateLimited(`sync:${accountHash}:${secretHash}`)) {
    // Do not query or write Neon while shedding load. Vercel request logs
    // retain the 429 count without turning rejected traffic into DB traffic.
    return c.json({ error: 'Too many sync requests for this account, slow down.', syncAttemptId: null }, 429);
  }

  const denialGeneration = await beginNegativeCacheFill('sync-denial');
  async function deny(payload: Omit<CachedSyncDenial, 'syncAttemptId'> & { syncAttemptId: number | null }) {
    // Only stable, explicit denials are replayable. Incomplete invalidation
    // and capture failures must be retried through the existing guarded path.
    if (['RECOVERY_PENDING', 'RECOVERY_CONTESTED', 'RECOVERY_REJECTED'].includes(payload.code)) {
      await publishNegativeCache('sync-denial', replayKey, denialGeneration, { ...payload, syncAttemptId: null });
    }
    return c.json(payload, 409);
  }

  const resolved = await resolvePlayer(accountHash, displayName, secretHash, pbsByBoss.size);
  if (!resolved) {
    return c.json({ ok: true, playerId: null, received: entries.length, updated: 0, syncAttemptId: null });
  }

  const {
    playerId,
    authorized,
    metadataChanged,
    created,
    bindingStatus,
    incumbentSecretHash,
    namesToInvalidate,
  } = resolved;

  if (!authorized) {
    // A diagnostics-only request (skipped list, no PBs) must not start or
    // advance install recovery; drop it like an unknown account.
    if (entries.length === 0) {
      return c.json({ ok: true, playerId: null, received: 0, updated: 0, syncAttemptId: null });
    }
    if (bindingStatus === 'revoked') {
      const syncAttemptId = await recordSyncAttempt({
        playerId,
        outcome: 'install_secret_mismatch',
        httpStatus: 409,
        receivedCount: entries.length,
        eligibleCount: pbsByBoss.size,
      });
      return deny(
        {
          error: 'This installation has been revoked for this account.',
          code: 'RECOVERY_REJECTED',
          recoveryId: null,
          retryAfterSeconds: 900,
          syncAttemptId,
        }
      );
    }

    let recoveryCandidate:
      | Awaited<ReturnType<typeof captureInstallRecoveryCandidate>>
      | null = null;
    try {
      if (incumbentSecretHash) {
        recoveryCandidate = await captureInstallRecoveryCandidate({
          playerId,
          incumbentSecretHash,
          candidateSecretHash: secretHash,
          displayName,
          receivedCount: entries.length,
          pbsByBoss,
        });
      }
    } catch (error) {
      // Recovery support must not turn a safe credential rejection into a 500.
      // Keep this credential- and payload-free for retained server logs.
      if (error instanceof RecoveryCandidateLimitError) {
        // Every recovery slot for this credential epoch is taken, so this
        // install was refused without a candidate. Log it so an operator can
        // spot slot flooding and reject junk candidates to free slots.
        console.warn('Recovery candidate limit reached; install refused without a candidate', {
          playerId,
        });
      } else {
        console.error('Failed to capture install recovery candidate', {
          playerId,
          error: error instanceof Error ? error.message : 'unknown error',
        });
      }
    }

    const syncAttemptId = await recordSyncAttempt({
      playerId,
      outcome: 'install_secret_mismatch',
      httpStatus: 409,
      receivedCount: entries.length,
      eligibleCount: pbsByBoss.size,
      recoveryCandidateId: recoveryCandidate?.id,
    });
    const code = recoveryCandidate
      ? recoveryCandidate.status === 'invalidation_pending'
        ? 'RECOVERY_INVALIDATION_PENDING'
        : recoveryCandidate.status === 'contested'
        ? 'RECOVERY_CONTESTED'
        : recoveryCandidate.status === 'invalidation_failed'
          ? 'RECOVERY_INVALIDATION_FAILED'
        : recoveryCandidate.status === 'rejected'
          ? 'RECOVERY_REJECTED'
          : 'RECOVERY_PENDING'
      : 'INSTALL_SECRET_MISMATCH';
    return deny(
      {
        error: 'This installation is not yet authorized for this account.',
        code,
        recoveryId: recoveryCandidate?.id ?? null,
        retryAfterSeconds: recoveryCandidate ? 900 : null,
        syncAttemptId,
      }
    );
  }

  // Read before this sync's insert so a genuinely new global boss can never
  // be mistaken for an existing one. Concurrent first insertions may both
  // invalidate, which is the safe direction for cache correctness.
  const alreadyKnownBosses = await findAlreadyKnownBosses([...pbsByBoss.keys()]);
  const committed = created
    ? {
        authorized: true,
        previousName: null,
        metadataChanged,
        namesToInvalidate,
        ...(await upsertPbs(playerId, pbsByBoss)),
      }
    : await commitExistingAuthorizedSync({
        playerId,
        secretHash,
        displayName,
        displayNameLower: displayName.toLowerCase(),
        pbsByBoss,
      });

  // An operator may have revoked or replaced this installation after the
  // initial lookup.
  // The transaction above locks and rechecks the player row before any name,
  // recovery-state, or PB mutation, so an in-flight former credential fails
  // closed instead of writing after the handoff boundary.
  if (!committed.authorized) {
    const syncAttemptId = await recordSyncAttempt({
      playerId,
      outcome: 'install_secret_mismatch',
      httpStatus: 409,
      receivedCount: entries.length,
      eligibleCount: pbsByBoss.size,
    });
    return c.json(
      {
        error: 'This installation is no longer authorized for this account.',
        code: 'INSTALL_SECRET_CHANGED',
        recoveryId: null,
        retryAfterSeconds: null,
        syncAttemptId,
      },
      409
    );
  }

  await recordPbRejections(playerId, rejections);
  await recordUntrackedKeys(new Set([...untracked.keys(), ...rawUntracked.keys()]));

  const finalMetadataChanged = created || committed.metadataChanged;
  const finalNamesToInvalidate = created ? namesToInvalidate : committed.namesToInvalidate;
  const { insertedBosses, improvedBosses } = committed;
  const changedBosses = [...insertedBosses, ...improvedBosses];
  const enabled = process.env.CLAN_FORWARDING_ENABLED === 'true';
  const hasChoice = enabled && (body?.clanCode !== undefined || body?.legacyClanUrl !== undefined);
  const memberChange = !created && (changedBosses.length > 0 || committed.previousName !== null);
  let clan;
  if (hasChoice || (enabled && (memberChange || untracked.size > 0))) {
    try {
      const result = await commitClanSync({
        playerId, displayName, previousName: committed.previousName,
        changes: Object.fromEntries(changedBosses.map(boss => [boss, pbsByBoss.get(boss)!])),
        clanCode: body?.clanCode, legacyClanUrl: body?.legacyClanUrl, untracked, preciseTiming,
      }, new Date());
      clan = result.response;
      c.set('pendingWebhook', result.pending);
      // A -> B -> A with identical PBs must apply the last choice too.
      if (hasChoice || result.reportedQueued) await invalidatePlayerSyncReplay(playerId);
    } catch {
      console.warn('Clan sync failed after authorized PB commit');
    }
  }
  const globallyNewBosses = new Set(insertedBosses.filter((boss) => !alreadyKnownBosses.has(boss)));
  const meaningfulChange = created || finalMetadataChanged || changedBosses.length > 0;
  if (created || finalMetadataChanged) await invalidateNegativeCache('player-missing');
  const syncAttemptId = meaningfulChange
    ? await recordSyncAttempt({
        playerId,
        outcome: 'accepted',
        httpStatus: 200,
        receivedCount: entries.length,
        eligibleCount: pbsByBoss.size,
        updatedCount: changedBosses.length,
      })
    : null;
  const invalidationTags: string[] = [];
  if (meaningfulChange) invalidationTags.push(cacheTags.recentSyncs);

  if (finalMetadataChanged) {
    invalidationTags.push(
      cacheTags.search,
      playerIdCacheTag(playerId),
      ...finalNamesToInvalidate.map(playerNameCacheTag)
    );
  }

  // stats: a new player OR any PB insertion, not a faster-time-only update.
  if (created || insertedBosses.length > 0) {
    invalidationTags.push(cacheTags.stats);
  }

  // bossList/search: only when the first-ever PB for a previously-absent
  // boss key is inserted, not for a player's own first time on a boss key
  // that already exists elsewhere in the database.
  if (globallyNewBosses.size > 0) {
    invalidationTags.push(cacheTags.bossList, cacheTags.search);
  }

  // Per-boss/profile/player tags: both insertion and improvement change the
  // boss leaderboard and this player's rank-bearing profile. Both the exact
  // and bucket tag are invalidated for each boss (not just whichever scheme
  // players.ts happens to be using for a given profile right now) so a
  // rolling deploy or an oversized (bucket-fallback) profile can never be
  // left stale depending on which scheme actually tagged its cached
  // response - see players.ts's profileCacheTags for the exact/bucket
  // selection this pairs with.
  if (changedBosses.length > 0) {
    invalidationTags.push(
      playerIdCacheTag(playerId),
      ...changedBosses.flatMap((boss) => [
        bossCacheTag(boss),
        profileBossExactCacheTag(boss),
        profileBossBucketCacheTag(boss),
      ])
    );
  }

  const snapshotPublishResult = meaningfulChange
    ? await publishPublicSnapshot()
    : 'disabled';
  const canInvalidateForPrimarySnapshot = snapshotPublishResult === 'published'
    || snapshotPublishResult === 'stale-rejected'
    || snapshotPublishResult === 'disabled';
  if (getPublicReadModelConfig().mode !== 'primary' || canInvalidateForPrimarySnapshot) {
    await invalidateSharedCache(invalidationTags);
  } else {
    // Keep the last known-good CDN response instead of invalidating it into a
    // known stale Redis snapshot. The durable PB write has already succeeded.
    console.warn('Skipped public cache invalidation after snapshot publication failure', {
      result: snapshotPublishResult,
    });
  }
  if (!hasChoice || clan) await rememberSuccessfulSync(replayKey, {
    playerId,
    received: entries.length,
  });

  return c.json({
    ok: true,
    playerId,
    received: entries.length,
    ...(clan && { clan }),
    updated: changedBosses.length,
    syncAttemptId,
  });
});

export default sync;
