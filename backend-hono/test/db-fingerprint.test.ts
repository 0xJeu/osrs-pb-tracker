import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { expect, it } from 'vitest';
import { db } from '../src/db/client.js';

const file = readFileSync(new URL('../../scripts/db-fingerprint.sql', import.meta.url), 'utf8');
const tableStatement = file.match(/^SELECT table_name[\s\S]*?;/m)![0];

async function fingerprint() {
  const { rows } = await db.execute(sql.raw(tableStatement));
  return rows.map((row) => Object.values(row)[0] as string);
}

it('fingerprints every application table and notices a write to any of them', async () => {
  const before = await fingerprint();
  const { rows } = await db.execute(sql`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`);
  expect(before.map((line) => line.split('|')[0]).sort()).toEqual(rows.map((row) => row.tablename).sort());

  // recovery_admin_login_limits was not covered, and is not cleared by truncateAll.
  await db.execute(sql`INSERT INTO recovery_admin_login_limits (key_hash, window_started_at, failure_count)
    VALUES ('fingerprint-test', now(), 1)`);
  try {
    expect(await fingerprint()).not.toEqual(before);
  } finally {
    await db.execute(sql`DELETE FROM recovery_admin_login_limits WHERE key_hash = 'fingerprint-test'`);
  }
});
