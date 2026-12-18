import { db } from '../db/client.js';
import { expiryCutoff, nextDeliveryState } from './clanState.js';
import { sendWebhook, signingSecret, signWebhook, type DeliveryResult, type Lookup } from './clanTransport.js';

type Event = { seq: number | string; id: string; type: string; occurredAt: Date | string; data: unknown };

export function clanEnvelope(row: Event, slug: string) {
  return {
    id: row.id, type: row.type, schemaVersion: 1, sequence: Number(row.seq),
    timestamp: new Date(row.occurredAt).toISOString(), clan: { slug }, data: row.data,
  };
}

type Claim = Event & {
  clan_id: number;
  slug: string;
  webhook_url: string;
  signing_secret_version: number;
  attempt_count: number;
  consecutive_failures: number;
  locked_until: string;
};

type Options = {
  background?: boolean;
  random?: () => number;
  timeoutMs?: number;
  lookup?: Lookup;
  send?: typeof sendWebhook;
};

let warned = false;

export function resetClanDelivery() {
  warned = false;
}

// Times in pb.reported are kept only until it is delivered or lost.
const BLANK_REPORTED = "CASE WHEN type = 'pb.reported' THEN jsonb_set(data, '{pbs}', '[]') ELSE data END";

// reportedOnly is the forwarding-off sweep: it expires pb.reported rows and nothing else.
async function maintain(now: Date, signal: AbortSignal, background: boolean, reportedOnly = false) {
  // Explicit redelivery retains dead_lettered_at through the first new attempt.
  // Its delivery window starts at requeue, without changing the envelope.
  const cutoff = expiryCutoff(now);
  // Null retention cutoffs disable both deletes on background drains.
  const eventCutoff = background ? null : new Date(+now - 30 * 86400_000);
  const membershipCutoff = background ? null : new Date(+now - 90 * 86400_000);
  const [counts] = await db.$client(`
    WITH expired AS (
      UPDATE clan_events SET status = 'dead_letter', dead_lettered_at = $1, last_error = 'expired',
        locked_until = NULL, next_attempt_at = NULL, data = ${BLANK_REPORTED}
      WHERE status IN ('pending', 'in_flight') AND occurred_at <= $2 AND ($3::timestamptz IS NULL OR occurred_at > $3)
        AND (dead_lettered_at IS NULL OR next_attempt_at <= $2) AND (NOT $5::boolean OR type = 'pb.reported')
      RETURNING clan_id, player_id, type
    ), cleared AS (
      UPDATE clan_memberships m SET reported_hash = NULL FROM expired e
      WHERE e.type = 'pb.reported' AND m.clan_id = e.clan_id AND m.player_id = e.player_id
    ), events AS (
      DELETE FROM clan_events WHERE occurred_at <= $3 RETURNING status
    ), memberships AS (
      DELETE FROM clan_memberships WHERE status = 'left' AND left_at <= $4 RETURNING 1
    )
    SELECT (SELECT count(*) FROM expired) +
           (SELECT count(*) FROM events WHERE status IN ('pending', 'in_flight')) AS expired,
           (SELECT count(*) FROM events) + (SELECT count(*) FROM memberships) AS pruned
  `, [now, cutoff, eventCutoff, membershipCutoff, reportedOnly],
  { fetchOptions: { signal } });
  return { expired: Number(counts.expired), pruned: Number(counts.pruned) };
}

// Claim one at a time so slow attempts cannot leave an unstarted batch leased.
// Lock the clan too and skip clans with live leases to serialize breaker updates.
// Scalar = runs the SKIP LOCKED subquery once. IN can rerun it per row and lease several events.
async function claim(now: Date, probes: number[], signal: AbortSignal): Promise<Claim | undefined> {
  const [row] = await db.$client(`
    UPDATE clan_events AS work
    SET status = 'in_flight', locked_until = $2
    FROM clans AS owner
    WHERE owner.id = work.clan_id AND work.seq = (
      SELECT e.seq FROM clan_events e JOIN clans c ON c.id = e.clan_id
      WHERE ((e.status = 'pending' AND e.next_attempt_at <= $1)
         OR (e.status = 'in_flight' AND e.locked_until < $1))
        AND (e.occurred_at > $4 OR (e.dead_lettered_at IS NOT NULL AND e.next_attempt_at > $4))
        AND c.status = 'active' AND c.webhook_url IS NOT NULL
        AND (c.retry_after IS NULL OR c.retry_after <= $1)
        AND NOT (c.id = ANY($3::int[]))
        AND NOT EXISTS (
          SELECT 1 FROM clan_events busy WHERE busy.clan_id = c.id
          AND busy.status = 'in_flight' AND busy.locked_until >= $1
        )
      ORDER BY e.seq LIMIT 1 FOR UPDATE OF c, e SKIP LOCKED
    )
    RETURNING work.seq, work.id, work.type, work.occurred_at AS "occurredAt", work.data,
      work.attempt_count, work.locked_until, work.clan_id, owner.slug, owner.webhook_url,
      owner.signing_secret_version, owner.consecutive_failures
  `, [now, new Date(+now + 30_000), probes, expiryCutoff(now)], { fetchOptions: { signal } });
  return row as Claim | undefined;
}

async function attempt(row: Claim, now: Date, timeoutMs: number, options: Options): Promise<DeliveryResult> {
  let secret: string;
  try {
    secret = signingSecret(row.clan_id, row.signing_secret_version);
  } catch {
    if (!warned) console.warn('Clan webhook signing is not configured');
    warned = true;
    return { status: null, error: 'not_configured' };
  }
  const timestamp = String(Math.floor(+now / 1000));
  const body = JSON.stringify(clanEnvelope(row, row.slug));
  const headers = {
    'webhook-id': row.id,
    'webhook-timestamp': timestamp,
    'webhook-signature': signWebhook(secret, row.id, timestamp, body),
  };
  try {
    return await (options.send ?? sendWebhook)(row.webhook_url, body, headers, timeoutMs, options.lookup);
  } catch {
    return { status: null, error: 'connection_failed' };
  }
}

async function finish(row: Claim, now: Date, result: DeliveryResult, random: () => number, signal: AbortSignal) {
  const { event, clan } = nextDeliveryState({
    outcome: result.error ? 'failure' : 'success', attemptCount: row.attempt_count,
    consecutiveFailures: row.consecutive_failures, now, random,
  });
  // A stale worker must not overwrite a new lease or an expired event.
  const updated = await db.$client(`
    WITH finished AS (
      UPDATE clan_events SET status = $3, attempt_count = $4, next_attempt_at = $5,
        dead_lettered_at = $6, last_http_status = $7, last_error = $8,
        last_attempt_at = $9, delivered_at = $10, locked_until = NULL,
        data = CASE WHEN $3 = 'pending' THEN data ELSE ${BLANK_REPORTED} END
      WHERE seq = $1 AND status = 'in_flight' AND locked_until = $2
      RETURNING clan_id, player_id, type, status
    ), cleared AS (
      UPDATE clan_memberships m SET reported_hash = NULL FROM finished f
      WHERE f.type = 'pb.reported' AND f.status = 'dead_letter'
        AND m.clan_id = f.clan_id AND m.player_id = f.player_id
    )
    UPDATE clans SET consecutive_failures = $11, retry_after = $12, updated_at = $9,
      last_success_at = CASE WHEN $3 = 'delivered' THEN $9 ELSE last_success_at END,
      last_failure_at = CASE WHEN $3 <> 'delivered' THEN $9 ELSE last_failure_at END
    WHERE id IN (SELECT clan_id FROM finished) RETURNING id
  `, [row.seq, row.locked_until, event.status, event.attemptCount, event.nextAttemptAt,
    event.deadLetteredAt, result.status, result.error, now, result.error ? null : now,
    clan.consecutiveFailures, clan.retryAfter], { fetchOptions: { signal } });
  return updated.length ? event.status : null;
}

export async function drainClans(now: Date, options: Options = {}) {
  const totals = { delivered: 0, failed: 0, deadLettered: 0, expired: 0, pruned: 0 };
  if (process.env.CLAN_FORWARDING_ENABLED !== 'true') {
    totals.expired = (await maintain(now, AbortSignal.timeout(8000), true, true)).expired;
    return totals;
  }
  const budget = options.background ? 8000 : 50_000;
  const deadline = performance.now() + budget;
  const signal = AbortSignal.timeout(budget);
  const probes: number[] = [];
  try {
    Object.assign(totals, await maintain(now, signal, !!options.background));
    for (let i = 0; i < (options.background ? 5 : 50) && !signal.aborted; i++) {
      const row = await claim(now, probes, signal);
      const remaining = Math.floor(deadline - performance.now());
      if (!row || remaining <= 0) break;
      if (row.consecutive_failures > 0) probes.push(row.clan_id);
      const result = await attempt(row, now, Math.min(5000, options.timeoutMs ?? 5000, remaining), options);
      const status = await finish(row, now, result, options.random ?? Math.random, signal);
      if (status === 'delivered') totals.delivered++;
      if (status === 'pending') totals.failed++;
      if (status === 'dead_letter') totals.deadLettered++;
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  }
  return totals;
}

export function scheduleClanDrain(now: Date) {
  if (process.env.CLAN_FORWARDING_ENABLED !== 'true') return;
  const task = new Promise<void>(resolve => setImmediate(resolve))
    .then(() => drainClans(now, { background: true }))
    .catch(() => console.warn('Clan delivery drain failed'));
  if (process.env.VERCEL) {
    void import('@vercel/functions').then(({ waitUntil }) => waitUntil(task)).catch(() => undefined);
  }
}
