import { db } from '../src/db/client.js';
import {
  clanEvents, clanMemberships, clanCodes, clanRequests, clans,
  feedback,
  installRecoveryCandidates,
  installRecoveryEvents,
  personalBests,
  playerInstallCredentialEvents,
  playerInstallCredentials,
  playerNameHistory,
  players,
  recoveryAdminLoginLimits,
  syncAttempts,
  untrackedPbKeys,
} from '../src/db/schema.js';

export async function truncateAll() {
  await db.batch([
    db.delete(clanEvents),
    db.delete(clanMemberships),
    db.delete(clanCodes),
    db.delete(clanRequests),
    db.delete(clans),
    db.delete(recoveryAdminLoginLimits),
    db.delete(installRecoveryEvents),
    db.delete(syncAttempts),
    db.delete(playerInstallCredentialEvents),
    db.delete(playerInstallCredentials),
    db.delete(installRecoveryCandidates),
    db.delete(personalBests),
    db.delete(playerNameHistory),
    db.delete(players),
    db.delete(feedback),
    db.delete(untrackedPbKeys),
  ]);
}

let counter = 0;

export async function insertTestPlayerWithPb(opts: {
  boss: string;
  timeSeconds: number;
  displayName?: string;
  accountHash?: string;
  updatedAt?: Date;
}) {
  counter += 1;
  const displayName = opts.displayName ?? `TestPlayer${counter}`;
  const [player] = await db
    .insert(players)
    .values({
      accountHash: opts.accountHash ?? `test-hash-${counter}`,
      displayName,
      displayNameLower: displayName.toLowerCase(),
      installSecretHash: 'test-secret-hash',
      updatedAt: opts.updatedAt ?? new Date(),
    })
    .returning();

  await db.insert(personalBests).values({
    playerId: player.id,
    boss: opts.boss,
    timeSeconds: opts.timeSeconds,
    updatedAt: opts.updatedAt ?? new Date(),
  });

  return player;
}

export async function insertManyTestPlayersWithPbs(
  rows: Array<{ boss: string; timeSeconds: number; displayName: string; accountHash: string; updatedAt?: Date }>
) {
  const insertedPlayers = await db
    .insert(players)
    .values(rows.map((row) => ({
      accountHash: row.accountHash,
      displayName: row.displayName,
      displayNameLower: row.displayName.toLowerCase(),
      installSecretHash: 'test-secret-hash',
      updatedAt: new Date(),
    })))
    .returning({ id: players.id, accountHash: players.accountHash });

  const playerIdByHash = new Map(insertedPlayers.map((player) => [player.accountHash, player.id]));
  await db.insert(personalBests).values(rows.map((row) => ({
    playerId: playerIdByHash.get(row.accountHash)!,
    boss: row.boss,
    timeSeconds: row.timeSeconds,
    updatedAt: row.updatedAt ?? new Date(),
  })));
}
