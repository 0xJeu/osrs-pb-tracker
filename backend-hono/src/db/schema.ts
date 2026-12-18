import type { WomGroupCheck } from '../lib/womGroupCheck.js';
import { sql } from 'drizzle-orm';
import { bigserial, boolean, uuid, uniqueIndex, check, bigint, pgTable, serial, integer, text, real, timestamp, unique, index, jsonb } from 'drizzle-orm/pg-core';

// A trigger-maintained revision for the public read model. Statement-level
// triggers on players, player_name_history, and personal_bests increment this
// row in the same transaction as every public-data mutation.
export const publicReadModelState = pgTable('public_read_model_state', {
  id: integer('id').primaryKey(),
  revision: bigint('revision', { mode: 'bigint' }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
});

export const players = pgTable(
  'players',
  {
    id: serial('id').primaryKey(),
    accountHash: text('account_hash').notNull().unique(),
    displayName: text('display_name').notNull(),
    displayNameLower: text('display_name_lower').notNull(),
    installSecretHash: text('install_secret_hash'),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  },
  (table) => ({
    nameLowerIdx: index('idx_players_name_lower').on(table.displayNameLower),
  })
);

export const playerNameHistory = pgTable(
  'player_name_history',
  {
    id: serial('id').primaryKey(),
    playerId: integer('player_id')
      .notNull()
      .references(() => players.id, { onDelete: 'cascade' }),
    displayName: text('display_name').notNull(),
    displayNameLower: text('display_name_lower').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  },
  (table) => ({
    playerNameUnique: unique().on(table.playerId, table.displayNameLower),
    nameLowerIdx: index('idx_player_name_history_lower').on(table.displayNameLower),
  })
);

export const personalBests = pgTable(
  'personal_bests',
  {
    id: serial('id').primaryKey(),
    playerId: integer('player_id')
      .notNull()
      .references(() => players.id, { onDelete: 'cascade' }),
    // Case-insensitivity is enforced at the application layer (all boss values
    // are lowercased before being written), not by the database — Postgres
    // text() has no NOCASE-equivalent collation like SQLite did.
    boss: text('boss').notNull(),
    timeSeconds: real('time_seconds').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
  },
  (table) => ({
    playerBossUnique: unique().on(table.playerId, table.boss),
    bossIdx: index('idx_pb_boss').on(table.boss),
  })
);

// An unknown install credential is retained only as a one-way hash and a
// quarantined, already-normalized PB submission. Approval authorizes the
// credential but deliberately does not apply this mutable snapshot; only the
// plugin's next normal faster-only sync can change public data.
export const installRecoveryCandidates = pgTable(
  'install_recovery_candidates',
  {
    id: serial('id').primaryKey(),
    playerId: integer('player_id')
      .notNull()
      .references(() => players.id, { onDelete: 'cascade' }),
    incumbentSecretHash: text('incumbent_secret_hash').notNull(),
    candidateSecretHash: text('candidate_secret_hash').notNull(),
    status: text('status').notNull().default('pending'),
    displayName: text('display_name').notNull(),
    payload: jsonb('payload').$type<Record<string, number>>().notNull(),
    payloadDigest: text('payload_digest').notNull(),
    attemptCount: integer('attempt_count').notNull().default(1),
    receivedCount: integer('received_count').notNull(),
    eligibleCount: integer('eligible_count').notNull(),
    equalCount: integer('equal_count').notNull(),
    improvedCount: integer('improved_count').notNull(),
    newCount: integer('new_count').notNull(),
    slowerCount: integer('slower_count').notNull(),
    missingCount: integer('missing_count').notNull(),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull(),
    promotedAt: timestamp('promoted_at', { withTimezone: true }),
    rejectedAt: timestamp('rejected_at', { withTimezone: true }),
  },
  (table) => ({
    // The same install may legitimately become a candidate again after a
    // different credential was promoted. Scope decisions to the incumbent
    // binding that existed when the candidate was captured.
    playerCredentialEpochUnique: unique().on(
      table.playerId,
      table.incumbentSecretHash,
      table.candidateSecretHash
    ),
    playerStatusIdx: index('idx_install_recovery_player_status').on(table.playerId, table.status),
    lastSeenAtIdx: index('idx_install_recovery_last_seen_at').on(table.lastSeenAt),
  })
);

// Install credentials are authorized per player rather than replacing one
// another. The legacy players.install_secret_hash column remains populated as
// a compatibility anchor while deployed code and recovery rows migrate, but
// this table is the authorization source of truth.
export const playerInstallCredentials = pgTable(
  'player_install_credentials',
  {
    id: serial('id').primaryKey(),
    playerId: integer('player_id')
      .notNull()
      .references(() => players.id, { onDelete: 'cascade' }),
    secretHash: text('secret_hash').notNull(),
    status: text('status').notNull().default('active'),
    source: text('source').notNull().default('legacy'),
    authorizedFromCandidateId: integer('authorized_from_candidate_id').references(
      () => installRecoveryCandidates.id,
      { onDelete: 'set null' }
    ),
    authorizedBy: text('authorized_by'),
    revokedBy: text('revoked_by'),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull(),
    authorizedAt: timestamp('authorized_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (table) => ({
    playerSecretUnique: unique().on(table.playerId, table.secretHash),
    playerStatusIdx: index('idx_player_install_credentials_player_status').on(
      table.playerId,
      table.status
    ),
    candidateIdx: index('idx_player_install_credentials_candidate').on(
      table.authorizedFromCandidateId
    ),
  })
);

// Separate audit trail for installation lifecycle decisions. Candidate events
// describe recovery review; these events also cover later per-install revoke
// actions without exposing credential hashes.
export const playerInstallCredentialEvents = pgTable(
  'player_install_credential_events',
  {
    id: serial('id').primaryKey(),
    credentialId: integer('credential_id')
      .notNull()
      .references(() => playerInstallCredentials.id, { onDelete: 'cascade' }),
    playerId: integer('player_id')
      .notNull()
      .references(() => players.id, { onDelete: 'cascade' }),
    eventType: text('event_type').notNull(),
    actor: text('actor').notNull(),
    reason: text('reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  },
  (table) => ({
    credentialCreatedAtIdx: index('idx_player_install_events_credential_created_at').on(
      table.credentialId,
      table.createdAt
    ),
    playerCreatedAtIdx: index('idx_player_install_events_player_created_at').on(
      table.playerId,
      table.createdAt
    ),
  })
);

// Immutable operator/system decisions for credential recovery. Credential
// hashes and PB payloads deliberately remain on the candidate row and are
// never copied into this support-facing trail.
export const installRecoveryEvents = pgTable(
  'install_recovery_events',
  {
    id: serial('id').primaryKey(),
    candidateId: integer('candidate_id')
      .notNull()
      .references(() => installRecoveryCandidates.id, { onDelete: 'cascade' }),
    playerId: integer('player_id')
      .notNull()
      .references(() => players.id, { onDelete: 'cascade' }),
    eventType: text('event_type').notNull(),
    actor: text('actor').notNull(),
    reason: text('reason'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  },
  (table) => ({
    candidateCreatedAtIdx: index('idx_install_recovery_events_candidate_created_at').on(
      table.candidateId,
      table.createdAt
    ),
    playerCreatedAtIdx: index('idx_install_recovery_events_player_created_at').on(
      table.playerId,
      table.createdAt
    ),
  })
);

// Shared brute-force state for the recovery-admin login. Only an HMAC-derived
// client key is stored; raw IP/header values never reach the database. Keeping
// this state in Postgres makes the limit survive Vercel cold starts and apply
// consistently across concurrent serverless instances.
export const recoveryAdminLoginLimits = pgTable(
  'recovery_admin_login_limits',
  {
    keyHash: text('key_hash').primaryKey(),
    failureCount: integer('failure_count').notNull().default(0),
    windowStartedAt: timestamp('window_started_at', { withTimezone: true }).notNull(),
  },
  (table) => ({
    windowStartedAtIdx: index('idx_recovery_admin_login_window_started_at').on(
      table.windowStartedAt
    ),
  })
);

// Operational support trail for meaningful accepted changes and rejected
// install bindings. Accepted no-ops and rate-limited requests are deliberately
// omitted so a sync storm cannot turn observability into database write load.
// The trail does not store account hashes, install-secret hashes, IP addresses,
// user agents, or PB payloads.
export const syncAttempts = pgTable(
  'sync_attempts',
  {
    id: serial('id').primaryKey(),
    playerId: integer('player_id')
      .notNull()
      .references(() => players.id, { onDelete: 'cascade' }),
    outcome: text('outcome').notNull(),
    httpStatus: integer('http_status').notNull(),
    receivedCount: integer('received_count').notNull(),
    eligibleCount: integer('eligible_count'),
    updatedCount: integer('updated_count'),
    recoveryCandidateId: integer('recovery_candidate_id').references(
      () => installRecoveryCandidates.id,
      { onDelete: 'set null' }
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  },
  (table) => ({
    playerCreatedAtIdx: index('idx_sync_attempts_player_created_at').on(table.playerId, table.createdAt),
    createdAtIdx: index('idx_sync_attempts_created_at').on(table.createdAt),
  })
);

// Deliberately minimal - just enough to triage. No IP/user-agent/account
// linkage is stored, both to keep row size small (site is in beta, feedback
// volume is unpredictable) and to avoid collecting more than we need from
// anonymous submitters. Review through the authenticated PB Tracker admin
// feedback endpoint; no public endpoint exposes this table.
export const feedback = pgTable(
  'feedback',
  {
    id: serial('id').primaryKey(),
    message: text('message').notNull(),
    // Optional short freeform tag for where the feedback came from, e.g. the
    // boss or player page the user was viewing - not a foreign key, just context.
    context: text('context'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  },
  (table) => ({
    createdAtIdx: index('idx_feedback_created_at').on(table.createdAt),
  })
);

const clanTimestamp = (name: string) => timestamp(name, { withTimezone: true });
export const clans = pgTable('clans', {
  id: serial('id').primaryKey(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull(),
  status: text('status').notNull().default('active'),
  suspendedBy: text('suspended_by', { enum: ['owner', 'admin'] }),
  legacyUrlChallengeHash: text('legacy_url_challenge_hash'),
  deletedAt: clanTimestamp('deleted_at'),
  webhookUrl: text('webhook_url'),
  legacyUrl: text('legacy_url').unique(),
  legacyUrlVerifiedAt: clanTimestamp('legacy_url_verified_at'),
  rawActivities: boolean('raw_activities').notNull().default(false),
  apiKeyHash: text('api_key_hash').notNull().unique(),
  signingSecretVersion: integer('signing_secret_version').notNull().default(1),
  consecutiveFailures: integer('consecutive_failures').notNull().default(0),
  retryAfter: clanTimestamp('retry_after'),
  lastSuccessAt: clanTimestamp('last_success_at'),
  lastFailureAt: clanTimestamp('last_failure_at'),
  createdAt: clanTimestamp('created_at').notNull(),
  updatedAt: clanTimestamp('updated_at').notNull(),
}, (t) => ({
  slugFormat: check('clan_slug_format', sql`${t.slug} ~ '^[a-z0-9-]{3,40}$'`),
  nameLength: check('clan_name_length', sql`length(${t.name}) <= 80`),
}));

export const clanRequests = pgTable('clan_requests', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  womGroupId: integer('wom_group_id').notNull(),
  womCheck: jsonb('wom_check').$type<WomGroupCheck>(),
  status: text('status', { enum: ['pending', 'approved', 'rejected', 'deleted'] }).notNull().default('pending'),
  ownerKeyHash: text('owner_key_hash').notNull().unique(),
  sessionEpoch: integer('session_epoch').notNull().default(1),
  clanId: integer('clan_id').unique().references(() => clans.id, { onDelete: 'set null' }),
  createdAt: clanTimestamp('created_at').notNull(),
  decidedAt: clanTimestamp('decided_at'),
}, (t) => ({
  nameLength: check('clan_request_name_length', sql`length(${t.name}) <= 80`),
  group: uniqueIndex('clan_request_group').on(t.womGroupId)
    .where(sql`${t.status} in ('pending', 'approved', 'deleted')`),
}));

const clanIdColumn = () => integer('clan_id').notNull().references(() => clans.id, { onDelete: 'cascade' });
export const clanCodes = pgTable('clan_codes', {
  code: text('code').primaryKey(),
  clanId: clanIdColumn(),
  status: text('status').notNull(),
  createdAt: clanTimestamp('created_at').notNull(),
  retiredAt: clanTimestamp('retired_at'),
}, (t) => ({
  active: uniqueIndex('clan_active_code').on(t.clanId).where(sql`${t.status} = 'active'`),
}));

export const clanMemberships = pgTable('clan_memberships', {
  id: serial('id').primaryKey(),
  clanId: clanIdColumn(),
  playerId: integer('player_id').notNull().references(() => players.id, { onDelete: 'cascade' }),
  status: text('status').notNull(),
  joinedVia: text('joined_via').notNull(),
  joinedAt: clanTimestamp('joined_at').notNull(),
  leftAt: clanTimestamp('left_at'),
  leftReason: text('left_reason'),
  // Hash of the last untracked set sent as pb.reported. Holds no times.
  reportedHash: text('reported_hash'),
}, (t) => ({
  membership: unique().on(t.clanId, t.playerId),
  active: uniqueIndex('clan_active_membership').on(t.playerId).where(sql`${t.status} = 'active'`),
  roster: index('clan_roster').on(t.clanId, t.status, t.playerId),
}));

export const clanEvents = pgTable('clan_events', {
  seq: bigserial('seq', { mode: 'number' }).primaryKey(),
  id: uuid('id').notNull().unique(),
  clanId: clanIdColumn(),
  playerId: integer('player_id').references(() => players.id, { onDelete: 'cascade' }),
  type: text('type').notNull(),
  data: jsonb('data').notNull(),
  occurredAt: clanTimestamp('occurred_at').notNull(),
  status: text('status').notNull(),
  attemptCount: integer('attempt_count').notNull().default(0),
  nextAttemptAt: clanTimestamp('next_attempt_at'),
  lockedUntil: clanTimestamp('locked_until'),
  lastAttemptAt: clanTimestamp('last_attempt_at'),
  lastHttpStatus: integer('last_http_status'),
  lastError: text('last_error'),
  deliveredAt: clanTimestamp('delivered_at'),
  deadLetteredAt: clanTimestamp('dead_lettered_at'),
}, (t) => ({
  due: index('clan_due').on(t.nextAttemptAt).where(sql`${t.status} IN ('pending','in_flight')`),
  cursor: index('clan_cursor').on(t.clanId, t.seq),
  status: index('clan_status').on(t.clanId, t.status),
  retention: index('clan_retention').on(t.occurredAt),
}));

// PB times we refused to publish, kept so a new RuneLite chat-parsing leak
// (e.g. a mid-fight phase time saved as a boss PB) shows up here before players
// report it. source: 'backend' (under a boss floor at sync time) or 'plugin'
// (the plugin's own guards skipped it and reported it). One row per player,
// boss, time and reason; repeats only bump seen_count/last_seen_at, so a
// misbehaving client cannot grow the table. Only authorized syncs write here.
export const pbRejections = pgTable(
  'pb_rejections',
  {
    id: serial('id').primaryKey(),
    playerId: integer('player_id')
      .notNull()
      .references(() => players.id, { onDelete: 'cascade' }),
    boss: text('boss').notNull(),
    timeSeconds: real('time_seconds').notNull(),
    reason: text('reason').notNull(),
    source: text('source').notNull(),
    seenCount: integer('seen_count').notNull().default(1),
    firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull(),
  },
  (table) => ({
    uniqueRejection: uniqueIndex('uq_pb_rejections_player_boss_time_reason').on(
      table.playerId, table.boss, table.timeSeconds, table.reason, table.source
    ),
    lastSeenIdx: index('idx_pb_rejections_last_seen_at').on(table.lastSeenAt),
  })
);

// Names only: which untracked activity keys clients send, so we can decide what
// to track next. No player and no time, so it holds nothing personal. Only
// authorized syncs write here.
export const untrackedPbKeys = pgTable('untracked_pb_keys', {
  key: text('key').primaryKey(),
  seenCount: integer('seen_count').notNull().default(1),
  firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull(),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull(),
});
