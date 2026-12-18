import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { isDeepStrictEqual } from 'node:util';
import { config } from 'dotenv';
import { resolveDatabaseUrl } from '../src/db/connection.js';
import { assertDatabaseTarget } from '../src/db/targetGuard.js';
import { verifyPbTrackerWebhook } from './fake-clan-receiver.js';

// Simulates the new plugin's two sends with fake players against the local
// destructive test database only. Usage: npm run e2e:clan-raw-feed:test -- --confirm
if (!process.argv.includes('--confirm')) {
  console.error('This script writes to the destructive test database. Re-run with --confirm.');
  process.exit(1);
}
const env = config({ path: '.env.test', override: true, quiet: true });
if (env.error || resolveDatabaseUrl() !== process.env.DATABASE_URL) {
  console.error('Missing .env.test or conflicting database target.');
  process.exit(1);
}
await assertDatabaseTarget('destructive-test');
process.env.CLAN_FORWARDING_ENABLED = 'true';
process.env.CLAN_WEBHOOK_ALLOW_INSECURE_LOCALHOST = 'true';
process.env.CLAN_WEBHOOK_SIGNING_MASTER_KEY = randomBytes(32).toString('base64');
delete process.env.VERCEL;

const { app } = await import('../src/app.js');
const { db } = await import('../src/db/client.js');
const { drainClans } = await import('../src/lib/clanDelivery.js');
const { createClan } = await import('../src/lib/clanAdmin.js');

const SLUG = 'e2e-raw-feed';
const FIXTURE_KEYS = ['tempoross', 'brutus', 'mad angel', 'zalcano', 'chambers of xeric 2 players',
  'shayzien basic agility course'];
const sql = db.$client;
let failed = false;

function check(name: string, ok: boolean) {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`);
  if (!ok) failed = true;
}
const same = isDeepStrictEqual;

async function cleanup() {
  await sql`DELETE FROM clans WHERE slug = ${SLUG}`;
  await sql`DELETE FROM players WHERE account_hash LIKE 'e2e-raw-%'`;
  await sql`DELETE FROM untracked_pb_keys WHERE key = ANY(${FIXTURE_KEYS})`;
}

type Hook = { type: string; data: any; valid: boolean };
const directBodies: any[] = [];
const hooks: Hook[] = [];
let signing = '';
const server = createServer(async (req, res) => {
  let raw = '';
  req.setEncoding('utf8');
  for await (const chunk of req) raw += chunk;
  if (req.url === '/clan/api/sync') {
    directBodies.push(JSON.parse(raw));
    res.writeHead(200).end('{}');
    return;
  }
  const headers = {
    id: String(req.headers['webhook-id']),
    timestamp: String(req.headers['webhook-timestamp']),
    signature: String(req.headers['webhook-signature']),
  };
  const event = JSON.parse(raw);
  hooks.push({ type: event.type, data: event.data, valid: verifyPbTrackerWebhook(signing, headers, raw) });
  res.writeHead(204).end();
});

// Background drains from each sync may still be running, so wait for quiet before asserting.
async function settle(expectedHooks: number) {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    await drainClans(new Date());
    const [open] = await sql`SELECT count(*)::int AS n FROM clan_events e JOIN clans c ON c.id = e.clan_id
      WHERE c.slug = ${SLUG} AND e.status IN ('pending', 'in_flight')`;
    if (open.n === 0 && hooks.length >= expectedHooks) {
      const idle = await drainClans(new Date());
      check(`drain after ${expectedHooks} hooks delivers nothing more`, idle.delivered === 0);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  check(`delivery settled with ${expectedHooks} hooks`, false);
}

type Player = { accountHash: string; displayName: string; installSecret: string };
const maple: Player = { accountHash: 'e2e-raw-maple', displayName: 'E2E Maple', installSecret: 'e2e-install-secret-maple' };
const birch: Player = { accountHash: 'e2e-raw-birch', displayName: 'E2E Birch', installSecret: 'e2e-install-secret-birch' };
const mapleUntracked = { tempoross: 334.2, brutus: 5.0, 'mad angel': 107.0 };
const maplePbs = { vorkath: 61.2, zulrah: 74, ...mapleUntracked, inferno: 12 };
const rawPbs = { ...maplePbs, 'chambers of xeric 2 players': 2166.6, 'shayzien basic agility course': 65.0 };

let legacyUrl = '';
// One plugin sync: today's body to the clan's own route, then the extended body to us.
async function pluginSync(player: Player, pbs: Record<string, number>, extra: Record<string, unknown> = {}) {
  const body = { ...player, pbs };
  if (extra.legacyClanUrl) {
    await fetch(`${legacyUrl}/api/sync`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
  }
  const res = await app.request('/api/sync', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, ...extra }),
  });
  return { status: res.status, body: (await res.json()) as any };
}
const mapleExtra = (pbs = rawPbs) => ({ rawPbs: pbs, preciseTiming: true, legacyClanUrl: legacyUrl });
const reportedPbs = (set: Record<string, number>) => Object.entries(set).sort(([a], [b]) => (a < b ? -1 : 1))
  .map(([key, timeSeconds]) => ({ key, timeSeconds }));

try {
  await cleanup();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing loopback address');
  const base = `http://127.0.0.1:${address.port}`;
  legacyUrl = `${base}/clan`;
  const clan = await createClan(SLUG, 'E2E Raw Feed', `${base}/hook`, legacyUrl, new Date(), undefined, true);
  signing = clan.signingSecret;

  const first = await pluginSync(maple, maplePbs, mapleExtra());
  const birchSync = await pluginSync(birch, { vorkath: 70, zalcano: 50 });
  await fetch(`${legacyUrl}/api/sync`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...birch, pbs: { vorkath: 70, zalcano: 50 } }),
  });
  await settle(2);

  const fields = ['accountHash', 'displayName', 'installSecret', 'pbs'];
  check('1 fake direct route got today\'s field set only',
    directBodies.length === 2 && directBodies.every((b) => same(Object.keys(b).sort(), fields)));

  const [mapleRow] = await sql`SELECT id FROM players WHERE account_hash = ${maple.accountHash}`;
  const mapleId = mapleRow?.id;
  const members = await sql`SELECT p.account_hash, m.joined_via FROM clan_memberships m
    JOIN players p ON p.id = m.player_id WHERE p.account_hash LIKE 'e2e-raw-%'`;
  check('2 Maple first sync is 200, member of e2e-raw-feed via legacy_url, Birch has no membership',
    first.status === 200 && first.body.clan?.status === 'member' && first.body.clan.clan.slug === SLUG
    && members.length === 1 && members[0].account_hash === maple.accountHash && members[0].joined_via === 'legacy_url');

  const bests = await sql`SELECT p.account_hash, b.boss FROM personal_bests b JOIN players p ON p.id = b.player_id
    WHERE p.account_hash LIKE 'e2e-raw-%' ORDER BY 1, 2`;
  const rejections = await sql`SELECT r.boss, r.reason FROM pb_rejections r JOIN players p ON p.id = r.player_id
    WHERE p.account_hash LIKE 'e2e-raw-%'`;
  check('3 personal_bests tracked only, inferno 12 rejected as below_floor only',
    same(bests.map((r) => `${r.account_hash}:${r.boss}`),
      ['e2e-raw-birch:vorkath', 'e2e-raw-maple:vorkath', 'e2e-raw-maple:zulrah'])
    && same(rejections.map((r) => `${r.boss}:${r.reason}`), ['inferno:below_floor']));

  check('5 Birch response is today\'s shape with no clan key',
    same(Object.keys(birchSync.body).sort(), ['ok', 'playerId', 'received', 'syncAttemptId', 'updated'])
    && birchSync.body.received === 2 && birchSync.body.updated === 1);

  const joined = hooks.find((h) => h.type === 'member.joined');
  const reported = hooks.find((h) => h.type === 'pb.reported');
  check('6 receiver got signed member.joined and pb.reported for Maple only, with the untracked set',
    hooks.length === 2 && !!joined && !!reported && hooks.every((h) => h.valid && h.data.player.id === mapleId)
    && same(reported.data, {
      player: { id: mapleId, displayName: maple.displayName }, validated: false,
      pbs: reportedPbs(mapleUntracked), preciseTiming: true,
    }));

  const again = await pluginSync(maple, maplePbs, mapleExtra());
  check('7a identical resend is deduplicated', again.status === 200 && again.body.deduplicated === true);
  await pluginSync(maple, { ...maplePbs, vorkath: 60.0 }, mapleExtra({ ...rawPbs, vorkath: 60.0 }));
  await settle(3);
  check('7b faster vorkath sends a signed pb.updated and no new pb.reported',
    same(hooks.map((h) => h.type), ['member.joined', 'pb.reported', 'pb.updated']) && hooks.every((h) => h.valid));

  const changed = { ...mapleUntracked, tempoross: 330.0 };
  await pluginSync(maple, { ...maplePbs, vorkath: 60.0, ...changed }, mapleExtra());
  await settle(4);
  check('8 changed set sends a new signed pb.reported with the full set',
    hooks.length === 4 && hooks[3].type === 'pb.reported' && hooks.every((h) => h.valid)
    && same(hooks[3].data.pbs, reportedPbs(changed)));

  const names = await sql`SELECT key, seen_count FROM untracked_pb_keys WHERE key = ANY(${FIXTURE_KEYS})`;
  const seen = Object.fromEntries(names.map((r) => [r.key, r.seen_count]));
  const columns = await sql`SELECT column_name FROM information_schema.columns
    WHERE table_name = 'untracked_pb_keys' ORDER BY column_name`;
  check('4 untracked_pb_keys has the fixture names and only its four columns',
    same(Object.keys(seen).sort(), [...FIXTURE_KEYS].sort()) && seen.tempoross >= 2
    && same(columns.map((r) => r.column_name), ['first_seen_at', 'key', 'last_seen_at', 'seen_count']));

  const rows = await sql`SELECT e.status, e.data FROM clan_events e JOIN clans c ON c.id = e.clan_id
    WHERE c.slug = ${SLUG} AND e.type = 'pb.reported'`;
  check('9 every pb.reported row is delivered with data.pbs blanked',
    rows.length >= 2 && rows.every((r) => r.status === 'delivered' && same(r.data.pbs, []) && r.data.player.id === mapleId));

  const profile = await (await app.request(`/api/players/${encodeURIComponent(maple.displayName)}`)).json() as any;
  const bosses = JSON.stringify(await (await app.request('/api/bosses')).json());
  const profileBosses = (profile.pbs ?? profile.personalBests ?? []).map((p: any) => p.boss).sort();
  check('10 website shows only tracked bosses and no fixture untracked key',
    same(profileBosses, ['vorkath', 'zulrah']) && FIXTURE_KEYS.every((k) => !bosses.includes(k)));
} catch (error) {
  console.log('FAIL script error:', error instanceof Error ? error.message : 'unknown');
  failed = true;
} finally {
  try { await cleanup(); } catch { check('cleanup', false); }
  server.close();
  server.closeAllConnections();
}
process.exit(failed ? 1 : 0);
