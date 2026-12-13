import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { config } from 'dotenv';
import { resolveDatabaseUrl } from '../src/db/connection.js';
import { assertDatabaseTarget, PlaceholderDatabaseError } from '../src/db/targetGuard.js';
import { displayCode, generateCode, normalizeLegacyUrl } from '../src/lib/clanCode.js';
import { signingSecret, validateWebhookUrl } from '../src/lib/clanTransport.js';
import { hashSecret } from '../src/lib/secret.js';

class UsageError extends Error {}

export async function guardClanTarget(role: string) {
  if (role !== 'destructive-test' && role !== 'seeded-staging') {
    throw new UsageError('Expected destructive-test or seeded-staging');
  }
  const env = config({ path: role === 'destructive-test' ? '.env.test' : '.env.staging', override: true, quiet: true });
  if (env.error || resolveDatabaseUrl() !== process.env.DATABASE_URL) {
    throw new UsageError('Missing environment file or conflicting database target');
  }
  await assertDatabaseTarget(role);
}

function newApiKey(id: number) {
  return `pbtk_${id}_${randomBytes(32).toString('base64url')}`;
}

async function assignCode(save: (code: string) => Promise<unknown>) {
  for (let retries = 0; ; retries++) {
    const code = generateCode();
    try {
      await save(code);
      return displayCode(code);
    } catch (error) {
      const failure = error as { code?: string; constraint?: string };
      if (retries >= 3 || failure.code !== '23505' || failure.constraint !== 'clan_codes_pkey') throw error;
    }
  }
}

function checkSlug(slug?: string): asserts slug is string {
  if (!slug || !/^[a-z0-9-]{3,40}$/.test(slug)) throw new UsageError('Invalid --slug');
}

// The CLI checks the target before importing the database, as does test/setup.ts.
export async function createClan(
  slug: string, name: string, webhookUrl: string | undefined, legacyUrl: string | undefined, now: Date
) {
  checkSlug(slug);
  if (!name.trim() || name.length > 80 || name.includes('\0')) throw new UsageError('Invalid --name');
  if (webhookUrl !== undefined && !validateWebhookUrl(webhookUrl)) throw new UsageError('Invalid --webhook-url');
  const legacy = normalizeLegacyUrl(legacyUrl);
  if (legacyUrl !== undefined && !legacy) throw new UsageError('Invalid --legacy-url');

  const { db } = await import('../src/db/client.js');
  const sql = db.$client;
  // The id forms part of the credential. Reserve it first so only the hash goes to Postgres.
  const [row] = await sql`SELECT nextval(pg_get_serial_sequence('clans', 'id'))::int AS id`;
  const id = Number(row.id);
  const secret = signingSecret(id, 1);
  const apiKey = newApiKey(id);
  const code = await assignCode(candidate => sql.transaction(tx => [
    tx`INSERT INTO clans (id, slug, name, webhook_url, legacy_url, legacy_url_verified_at,
                          api_key_hash, created_at, updated_at)
       VALUES (${id}, ${slug}, ${name}, ${webhookUrl ?? null}, ${legacy}, ${legacy ? now : null},
               ${hashSecret(apiKey)}, ${now}, ${now})`,
    tx`INSERT INTO clan_codes (code, clan_id, status, created_at) VALUES (${candidate}, ${id}, 'active', ${now})`,
  ]));
  return { id, slug, code, apiKey, signingSecret: secret };
}

export async function runClanCommand([command, ...args]: string[], now: Date): Promise<string> {
  const { values } = parseArgs({
    args,
    options: {
      slug: { type: 'string' },
      name: { type: 'string' },
      'webhook-url': { type: 'string' },
      'legacy-url': { type: 'string' },
      shell: { type: 'boolean' },
      url: { type: 'string' },
      none: { type: 'boolean' },
      hours: { type: 'string' },
      confirm: { type: 'boolean' },
    },
  });
  const { slug, shell, url, none } = values;
  if (command === 'create') {
    const result = await createClan(slug ?? '', values.name ?? '', values['webhook-url'], values['legacy-url'], now);
    if (!shell) return JSON.stringify(result);
    return [
      `export CLAN_CODE=${result.code}`,
      `export CLAN_API_KEY=${result.apiKey}`,
      `export CLAN_SIGNING_SECRET=${result.signingSecret}`,
    ].join('\n');
  }

  const { db } = await import('../src/db/client.js');
  const sql = db.$client;
  if (command === 'list') {
    return JSON.stringify(await sql`SELECT id, slug, name, status, consecutive_failures, retry_after
                                    FROM clans ORDER BY id`);
  }
  if (command === 'reset') {
    if (!values.confirm || args.length !== 1) throw new UsageError('Use reset --confirm');
    const counts = await sql.transaction(tx => [
      tx`WITH gone AS (DELETE FROM clan_events RETURNING 1) SELECT count(*)::int AS events FROM gone`,
      tx`WITH gone AS (DELETE FROM clan_memberships RETURNING 1) SELECT count(*)::int AS memberships FROM gone`,
      tx`WITH gone AS (DELETE FROM clan_codes RETURNING 1) SELECT count(*)::int AS codes FROM gone`,
      tx`WITH gone AS (DELETE FROM clans RETURNING 1) SELECT count(*)::int AS clans FROM gone`,
      tx`WITH gone AS (DELETE FROM players WHERE account_hash LIKE 'drive-%' RETURNING 1)
         SELECT count(*)::int AS players FROM gone`,
    ]);
    return JSON.stringify(Object.assign({}, ...counts.map(rows => rows[0])));
  }

  checkSlug(slug);
  const [clan] = await sql`SELECT id FROM clans WHERE slug = ${slug}`;
  if (!clan) throw new UsageError('Unknown clan');
  const id = Number(clan.id);
  switch (command) {
    case 'set-webhook': {
      if (none ? url !== undefined : !url || !validateWebhookUrl(url)) {
        throw new UsageError('Specify --url with a valid webhook URL or --none');
      }
      await sql`UPDATE clans SET webhook_url = ${url ?? null}, updated_at = ${now} WHERE id = ${id}`;
      return 'Webhook updated';
    }
    case 'rotate-code':
      return assignCode(candidate => sql.transaction(tx => [
        tx`UPDATE clan_codes SET status = 'retired', retired_at = ${now} WHERE clan_id = ${id} AND status = 'active'`,
        tx`INSERT INTO clan_codes (code, clan_id, status, created_at) VALUES (${candidate}, ${id}, 'active', ${now})`,
      ]));
    case 'rotate-signing-secret': {
      signingSecret(id, 1); // Refuse before changing the version if the master key is missing.
      const [row] = await sql`UPDATE clans SET signing_secret_version = signing_secret_version + 1, updated_at = ${now}
                              WHERE id = ${id} RETURNING signing_secret_version`;
      const secret = signingSecret(id, row.signing_secret_version);
      return shell ? `export CLAN_SIGNING_SECRET=${secret}` : secret;
    }
    case 'rotate-api-key': {
      const key = newApiKey(id);
      await sql`UPDATE clans SET api_key_hash = ${hashSecret(key)}, updated_at = ${now} WHERE id = ${id}`;
      return shell ? `export CLAN_API_KEY=${key}` : key;
    }
    case 'age-events': {
      const hours = Number(values.hours);
      if (!Number.isSafeInteger(hours) || hours <= 0) throw new UsageError('Expected positive integer --hours');
      const [rows] = await sql.transaction(tx => [
        tx`WITH aged AS (
             UPDATE clan_events SET occurred_at = occurred_at - make_interval(hours => ${hours}),
               next_attempt_at = next_attempt_at - make_interval(hours => ${hours}),
               last_attempt_at = last_attempt_at - make_interval(hours => ${hours}),
               locked_until = locked_until - make_interval(hours => ${hours})
             WHERE clan_id = ${id} AND status IN ('pending', 'in_flight') RETURNING 1
           ) SELECT count(*)::int AS events FROM aged`,
        tx`UPDATE clans SET retry_after = retry_after - make_interval(hours => ${hours}), updated_at = ${now}
           WHERE id = ${id}`,
      ]);
      return JSON.stringify(rows[0]);
    }
    default:
      throw new UsageError('Unknown clan command');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await guardClanTarget(process.argv[2]);
    console.log(await runClanCommand(process.argv.slice(3), new Date()));
  } catch (error) {
    // Driver exceptions can contain query arguments or environment details.
    console.error(error instanceof UsageError || error instanceof PlaceholderDatabaseError
      ? error.message : 'Clan command failed. Check target, signing key and arguments.');
    process.exitCode = 1;
  }
}
