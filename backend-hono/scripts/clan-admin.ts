import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { config } from 'dotenv';
import { resolveDatabaseUrl } from '../src/db/connection.js';
import { assertDatabaseTarget, PlaceholderDatabaseError } from '../src/db/targetGuard.js';
import { validateWebhookUrl } from '../src/lib/clanTransport.js';
import {
  checkSlug, createClan, rotateApiKey, rotateCode, rotateSigningSecret, setWebhook, UsageError,
} from '../src/lib/clanAdmin.js';

export { createClan };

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

export async function runClanCommand([command, ...args]: string[], now: Date): Promise<string> {
  const { values } = parseArgs({
    args,
    options: {
      slug: { type: 'string' },
      name: { type: 'string' },
      'webhook-url': { type: 'string' },
      'legacy-url': { type: 'string' },
      'raw-activities': { type: 'boolean' },
      shell: { type: 'boolean' },
      url: { type: 'string' },
      none: { type: 'boolean' },
      days: { type: 'string' },
      hours: { type: 'string' },
      confirm: { type: 'boolean' },
    },
  });
  const { slug, shell, url, none } = values;
  if (command === 'create') {
    const result = await createClan(slug ?? '', values.name ?? '', values['webhook-url'], values['legacy-url'], now, undefined, values['raw-activities']);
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
      await setWebhook(id, url ?? null, now);
      return 'Webhook updated';
    }
    case 'rotate-code':
      return rotateCode(id, now, true);
    case 'rotate-signing-secret': {
      const secret = await rotateSigningSecret(id, now);
      return shell ? `export CLAN_SIGNING_SECRET=${secret}` : secret;
    }
    case 'rotate-api-key': {
      const key = await rotateApiKey(id, now);
      return shell ? `export CLAN_API_KEY=${key}` : key;
    }
    case 'age-deleted': {
      const days = Number(values.days);
      if (!Number.isSafeInteger(days) || days <= 0) throw new UsageError('Expected positive integer --days');
      const rows = await sql`UPDATE clans SET deleted_at = deleted_at - make_interval(days => ${days}),
        updated_at = ${now} WHERE id = ${id} AND status = 'deleted' RETURNING id`;
      if (!rows.length) throw new UsageError('Clan is not deleted');
      return JSON.stringify({ clans: rows.length });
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
