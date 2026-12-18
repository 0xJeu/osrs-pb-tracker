import { randomUUID } from 'node:crypto';
import { db } from '../db/client.js';
import { displayCode, normalizeCode, normalizeLegacyUrl } from './clanCode.js';
import { sortedUntracked, untrackedHash } from './trackedBosses.js';

interface ClanSync {
  playerId: number;
  displayName: string;
  previousName: string | null;
  changes: Record<string, number>;
  clanCode?: unknown;
  legacyClanUrl?: unknown;
  untracked: Map<string, number>;
  preciseTiming: boolean | null;
}

export async function commitClanSync(input: ClanSync, now: Date) {
  const { playerId, displayName, previousName, changes, clanCode, legacyClanUrl, untracked, preciseTiming } = input;
  const legacy = (clanCode === undefined || clanCode === '') && legacyClanUrl !== undefined;
  const code = legacy ? null : normalizeCode(clanCode);
  const url = legacy ? normalizeLegacyUrl(legacyClanUrl) : null;
  const choice = legacy ? 'legacy_url' : clanCode === '' ? 'none' : 'clan_code';

  // Serialize explicit choices per player. The second statement gets a fresh
  // snapshot after the lock. Its writes and outbox entries commit together.
  const explicit = clanCode !== undefined || legacyClanUrl !== undefined;
  const statement = `
      WITH current_member AS (
        SELECT m.clan_id, c.slug, c.name, m.reported_hash
        FROM clan_memberships m JOIN clans c ON c.id = m.clan_id
        WHERE m.player_id = $1 AND m.status = 'active' FOR UPDATE OF m
      ), target AS (
        SELECT c.id, c.slug, c.name, c.status, active.code, supplied.status AS code_status,
          (c.raw_activities AND c.webhook_url IS NOT NULL) AS reportable
        FROM clans c
        JOIN clan_codes active ON active.clan_id = c.id AND active.status = 'active'
        LEFT JOIN clan_codes supplied ON supplied.clan_id = c.id AND supplied.code = $2
        WHERE supplied.code IS NOT NULL OR
          (c.legacy_url = $3 AND c.legacy_url_verified_at IS NOT NULL AND c.status = 'active')
        FOR SHARE OF c
      ), decision AS (
        SELECT t.id, t.slug, t.name, t.code, t.reportable, m.clan_id AS old_id,
          CASE WHEN m.clan_id IS NOT NULL THEN jsonb_build_object('slug',m.slug,'name',m.name) END AS prior,
          CASE
            WHEN $4::text = 'none' THEN 'none'
            WHEN $4 = 'legacy_url' AND t.id IS NULL THEN 'legacy_url_unrecognized'
            WHEN $4 = 'clan_code' AND $2::text IS NULL THEN 'invalid_code'
            WHEN t.id IS NULL THEN 'unknown_code'
            WHEN t.status <> 'active' THEN 'clan_unavailable'
            WHEN EXISTS (SELECT 1 FROM clan_memberships
              WHERE player_id = $1 AND clan_id = t.id AND status = 'removed') THEN 'removed'
            WHEN t.code_status = 'retired' AND t.id IS DISTINCT FROM m.clan_id THEN 'code_retired'
            ELSE 'member'
          END AS outcome
        FROM (SELECT 1) seed LEFT JOIN current_member m ON true LEFT JOIN target t ON true
      ), departed AS (
        UPDATE clan_memberships m SET status = 'left', left_at = $5::timestamptz,
          left_reason = CASE WHEN d.outcome = 'none' THEN 'opted_out' ELSE 'switched_clan' END
        FROM decision d WHERE m.player_id = $1 AND m.clan_id = d.old_id AND m.status = 'active'
          AND (d.outcome = 'none' OR (d.outcome = 'member' AND d.id <> d.old_id))
        RETURNING m.clan_id, m.left_reason
      ), joined AS (
        INSERT INTO clan_memberships (clan_id,player_id,status,joined_via,joined_at,reported_hash)
        SELECT id, $1, 'active', $4, $5,
          CASE WHEN reportable AND $13::jsonb <> '[]'::jsonb THEN $14::text END FROM decision
        WHERE outcome = 'member' AND (old_id IS NULL OR EXISTS (SELECT 1 FROM departed))
        ON CONFLICT (clan_id,player_id) DO UPDATE SET status = 'active',
          joined_via = excluded.joined_via, joined_at = excluded.joined_at,
          left_at = NULL, left_reason = NULL, reported_hash = excluded.reported_hash
        WHERE clan_memberships.status = 'left'
        RETURNING clan_id, reported_hash
      ), snapshot AS (
        SELECT boss, time_seconds, to_char(updated_at AT TIME ZONE 'UTC',
          'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS recorded FROM personal_bests WHERE player_id = $1
      ), existing AS (
        SELECT clan_id AS id FROM current_member
        WHERE NOT EXISTS (SELECT 1 FROM departed)
      ), reported AS (
        UPDATE clan_memberships m SET reported_hash = $14::text
        FROM current_member cm JOIN clans c ON c.id = cm.clan_id
        WHERE m.player_id = $1 AND m.clan_id = cm.clan_id AND m.status = 'active'
          AND NOT EXISTS (SELECT 1 FROM departed) AND $13::jsonb <> '[]'::jsonb
          AND c.status = 'active' AND c.raw_activities AND c.webhook_url IS NOT NULL
          AND cm.reported_hash IS DISTINCT FROM $14::text
        RETURNING m.clan_id
      ), events (id, clan_id, kind, detail, ord) AS (
        SELECT $6::uuid, clan_id, 'member.left', jsonb_build_object('reason', left_reason), 0 FROM departed
        UNION ALL
        SELECT $7::uuid, clan_id, 'member.joined', jsonb_build_object('joinedVia', $4, 'pbs',
          (SELECT coalesce(jsonb_agg(jsonb_build_object('boss', boss, 'timeSeconds', time_seconds,
            'recordedAt', recorded) ORDER BY boss), '[]') FROM snapshot)), 1 FROM joined
        UNION ALL
        SELECT $8::uuid, id, 'pb.updated', jsonb_build_object('pbs',
          (SELECT jsonb_agg(jsonb_build_object('boss', boss, 'timeSeconds', $9::jsonb -> boss,
            'recordedAt', recorded) ORDER BY boss) FROM snapshot WHERE $9::jsonb ? boss)), 2
        FROM existing WHERE $9::jsonb <> '{}'
        UNION ALL
        SELECT $10::uuid, id, 'member.renamed', jsonb_build_object('previousDisplayName', $11::text), 3
        FROM existing WHERE $11::text IS NOT NULL
        UNION ALL
        SELECT $16::uuid, clan_id, 'pb.reported', jsonb_build_object('validated', false,
          'pbs', $13::jsonb, 'preciseTiming', $15::jsonb), 4
        FROM (SELECT clan_id FROM reported UNION ALL SELECT clan_id FROM joined WHERE reported_hash IS NOT NULL) r
      ), queued AS (
        INSERT INTO clan_events (id, clan_id, player_id, type, data, occurred_at, status, next_attempt_at)
        SELECT e.id, e.clan_id, $1, e.kind, e.detail || $12::jsonb, $5,
          CASE WHEN c.webhook_url IS NULL THEN 'stored' ELSE 'pending' END,
          CASE WHEN c.webhook_url IS NOT NULL THEN $5::timestamptz END
        FROM events e JOIN clans c ON c.id = e.clan_id WHERE c.status = 'active'
        ORDER BY e.ord
        RETURNING status, type
      )
      SELECT decision.*, EXISTS (SELECT 1 FROM queued WHERE status = 'pending') AS pending,
        EXISTS (SELECT 1 FROM queued WHERE type = 'pb.reported') AS reported FROM decision
    `;
  const params = [playerId, code, url, choice, now, randomUUID(), randomUUID(), randomUUID(),
      JSON.stringify(changes), randomUUID(), previousName, JSON.stringify({ player: { id: playerId, displayName } }),
      JSON.stringify(sortedUntracked(untracked)), untrackedHash(untracked), JSON.stringify(preciseTiming), randomUUID()];
  // Old clients cannot change membership. Lock only the indexed active row.
  const [result] = explicit
    ? (await db.$client.transaction(tx => [
        tx('SELECT id FROM players WHERE id = $1 FOR UPDATE', [playerId]),
        tx(statement, params),
      ]))[1]
    : await db.$client(statement, params);
  const pending = Boolean(result.pending);
  const reportedQueued = Boolean(result.reported);
  if (!explicit) return { pending, reportedQueued };
  const status = String(result.outcome);
  if (status === 'none') return { pending, reportedQueued, response: { status } };
  if (status === 'member') {
    return { pending, reportedQueued, response: { status, clan: { slug: result.slug, name: result.name }, code: displayCode(result.code) } };
  }
  return { pending, reportedQueued, response: { status, currentClan: result.prior } };
}
