import { randomBytes } from 'node:crypto';
import { displayCode, generateCode, normalizeLegacyUrl } from './clanCode.js';
import { validSlug } from './clanPortalAuth.js';
import { signingSecret, validateWebhookUrl } from './clanTransport.js';
import { hashSecret } from './secret.js';

export class UsageError extends Error {}

function newApiKey(id: number) {
  return `pbtk_${id}_${randomBytes(32).toString('base64url')}`;
}

async function assignCode(save: (code: string) => Promise<unknown>) {
  for (let retries = 0; ; retries++) {
    try {
      return await saveOnce(save);
    } catch (error) {
      const failure = error as { code?: string; constraint?: string };
      if (retries >= 3 || failure.code !== '23505' || failure.constraint !== 'clan_codes_pkey') throw error;
    }
  }
}

export function checkSlug(slug?: string): asserts slug is string {
  if (!validSlug(slug)) throw new UsageError('Invalid --slug');
}

// The CLI checks the target before importing the database, as does test/setup.ts.
export async function createClan(
  slug: string, name: string, webhookUrl: string | undefined, legacyUrl: string | undefined, now: Date, requestId?: number, rawActivities = false
) {
  checkSlug(slug);
  if (!name.trim() || name.length > 80 || name.includes('\0')) throw new UsageError('Invalid --name');
  if (webhookUrl !== undefined && !validateWebhookUrl(webhookUrl)) throw new UsageError('Invalid --webhook-url');
  const legacy = normalizeLegacyUrl(legacyUrl);
  if (legacyUrl !== undefined && !legacy) throw new UsageError('Invalid --legacy-url');

  const { db } = await import('../db/client.js');
  const sql = db.$client;
  // The id forms part of the credential. Reserve it first so only the hash goes to Postgres.
  const [row] = await sql`SELECT nextval(pg_get_serial_sequence('clans', 'id'))::int AS id`;
  const id = Number(row.id);
  const secret = signingSecret(id, 1);
  const apiKey = newApiKey(id);
  const save = async (candidate: string) => {
    // Lock the pending decision before provisioning. A concurrent decision
    // leaves the INSERT empty, so neither dependent write can run.
    const inserted = await sql`
      WITH created AS (
        INSERT INTO clans (id, slug, name, webhook_url, legacy_url, legacy_url_verified_at, raw_activities,
                           api_key_hash, created_at, updated_at)
        SELECT ${id}, ${slug}, ${name}, ${webhookUrl ?? null}, ${legacy}, ${legacy ? now : null}, ${rawActivities},
               ${hashSecret(apiKey)}, ${now}, ${now}
        WHERE ${requestId ?? null}::int IS NULL OR EXISTS (
          SELECT 1 FROM clan_requests WHERE id = ${requestId ?? null} AND status = 'pending' FOR UPDATE
        ) RETURNING id
      ), approved AS (
        UPDATE clan_requests SET status = 'approved', clan_id = created.id, decided_at = ${now}
        FROM created WHERE clan_requests.id = ${requestId ?? null}
      )
      INSERT INTO clan_codes (code, clan_id, status, created_at)
      SELECT ${candidate}, id, 'active', ${now} FROM created RETURNING code`;
    if (!inserted.length) throw new RequestNotPending();
  };
  const code = requestId ? await saveOnce(save) : await assignCode(save);
  return { id, slug, code, apiKey, signingSecret: secret };
}

export class RequestNotPending extends Error {}

async function saveOnce(save: (code: string) => Promise<unknown>) {
  const code = generateCode();
  await save(code);
  return displayCode(code);
}

export async function setWebhook(id: number, url: string | null, now: Date) {
  const { db } = await import('../db/client.js');
  await db.$client`UPDATE clans SET webhook_url = ${url}, updated_at = ${now} WHERE id = ${id}`;
}

export async function rotateCode(id: number, now: Date, cli = false) {
  const { db } = await import('../db/client.js');
  const assign = cli ? assignCode : saveOnce;
  return assign(candidate => db.$client.transaction(tx => [
    tx`UPDATE clan_codes SET status = 'retired', retired_at = ${now} WHERE clan_id = ${id} AND status = 'active'`,
    tx`INSERT INTO clan_codes (code, clan_id, status, created_at) VALUES (${candidate}, ${id}, 'active', ${now})`,
  ]));
}

export async function rotateSigningSecret(id: number, now: Date) {
  const { db } = await import('../db/client.js');
  signingSecret(id, 1);
  const [row] = await db.$client`UPDATE clans SET signing_secret_version = signing_secret_version + 1,
    updated_at = ${now} WHERE id = ${id} RETURNING signing_secret_version`;
  return signingSecret(id, row.signing_secret_version);
}

export async function rotateApiKey(id: number, now: Date) {
  const { db } = await import('../db/client.js');
  const key = newApiKey(id);
  await db.$client`UPDATE clans SET api_key_hash = ${hashSecret(key)}, updated_at = ${now} WHERE id = ${id}`;
  return key;
}
