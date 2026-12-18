import { once } from 'node:events';
import { createServer } from 'node:http';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { app } from '../src/app.js';
import { db } from '../src/db/client.js';
import { clanEvents, clanMemberships, clans, personalBests, untrackedPbKeys } from '../src/db/schema.js';
import * as delivery from '../src/lib/clanDelivery.js';
import { createClan, syncClan } from './clanFixtures.js';

const { drainClans } = delivery;
const hour = 3600_000;
const setA = { tempoross: 334.2, brutus: 5, 'mad angel': 107 };
const setB = { tempoross: 330, brutus: 5, 'mad angel': 107 };
let url: string;
let status: number;
let calls: string[];
let server: ReturnType<typeof createServer>;

beforeEach(async () => {
  vi.spyOn(delivery, 'scheduleClanDrain').mockImplementation(() => {});
  status = 204;
  calls = [];
  server = createServer(async (req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    for await (const chunk of req) raw += chunk;
    calls.push(raw);
    res.writeHead(status).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing loopback address');
  url = 'http://127.0.0.1:' + address.port + '/hook';
});

afterEach(async () => {
  vi.restoreAllMocks();
  const closed = once(server, 'close');
  server.close();
  server.closeAllConnections();
  await closed;
});

const events = () => db.select().from(clanEvents).orderBy(clanEvents.seq);
const types = async () => (await events()).map(row => row.type);
const reported = async () => (await events()).filter(row => row.type === 'pb.reported');
const hashOf = async () => (await db.select().from(clanMemberships))[0].reportedHash;
const pbs = (set: Record<string, number>) => Object.entries(set).sort(([a], [b]) => (a < b ? -1 : 1))
  .map(([key, timeSeconds]) => ({ key, timeSeconds }));

async function member(raw = true, webhook: string | null = url) {
  const clan = await createClan('alpha', webhook ?? undefined, undefined, raw);
  const res = await syncClan(clan.code, { pbs: { vorkath: 68.4, ...setA }, preciseTiming: true });
  expect(res.status).toBe(200);
  return { clan, playerId: (await res.json()).playerId as number };
}

it('queues pb.reported on join, then only when the untracked set changes', async () => {
  const { playerId } = await member();
  const [joined, report] = await events();
  expect([joined.type, report.type]).toEqual(['member.joined', 'pb.reported']);
  expect(report.data).toEqual({
    player: { id: playerId, displayName: 'Test Clan' }, validated: false, pbs: pbs(setA), preciseTiming: true,
  });
  const resend = await syncClan(undefined, { pbs: { vorkath: 60, ...setA } });
  expect((await resend.json()).deduplicated).toBeUndefined();
  expect(await types()).toEqual(['member.joined', 'pb.reported', 'pb.updated']);
  await syncClan(undefined, { pbs: { vorkath: 60, ...setB } });
  const rows = await reported();
  expect(rows).toHaveLength(2);
  expect(rows[1].data).toMatchObject({ pbs: pbs(setB), preciseTiming: null });
  expect(JSON.stringify(rows.map(row => row.data))).not.toContain('vorkath');
});

it('queues three pb.reported for A, B, A inside the replay window', async () => {
  await member();
  for (const set of [setB, setA]) {
    const res = await syncClan(undefined, { pbs: { vorkath: 68.4, ...set } });
    expect((await res.json()).deduplicated).toBeUndefined();
  }
  expect((await reported()).map(row => (row.data as { pbs: unknown }).pbs)).toEqual([pbs(setA), pbs(setB), pbs(setA)]);
});

it('queues nothing for a clan without the flag, a webhook, or active status, or an empty set or non-member', async () => {
  await member(false);
  expect(await types()).toEqual(['member.joined']);
  await db.delete(clanEvents);
  await db.delete(clanMemberships);
  await db.update(clans).set({ rawActivities: true, status: 'suspended' });
  await syncClan(undefined, { pbs: { vorkath: 60, ...setB } });
  expect(await events()).toEqual([]);
  await db.delete(clans);
  await member(true, null);
  expect(await types()).toEqual(['member.joined']);
  await db.delete(clanEvents);
  await db.update(clans).set({ webhookUrl: url });
  await syncClan(undefined, { pbs: { vorkath: 55 } });
  expect(await types()).toEqual(['pb.updated']);
  await db.delete(clanEvents);
  await syncClan('', { pbs: { vorkath: 54, ...setA } });
  await syncClan(undefined, { pbs: { vorkath: 53, ...setB } });
  expect(await types()).toEqual(['member.left']);
});

it('leaves unknown accounts unchanged and reports for an existing member with only untracked keys', async () => {
  const clan = await createClan('alpha', url, undefined, true);
  const unknown = await syncClan(clan.code, { accountHash: 'drive-unknown', pbs: setA });
  expect(await unknown.json()).toMatchObject({ ok: true, playerId: null });
  expect(await events()).toEqual([]);
  const { playerId } = await (await syncClan(clan.code, { pbs: { vorkath: 68.4 } })).json();
  expect(await types()).toEqual(['member.joined']);
  const only = await syncClan(undefined, { pbs: setA });
  expect((await only.json()).playerId).toBe(playerId);
  expect(await types()).toEqual(['member.joined', 'pb.reported']);
});

it('blanks on delivery, keeps the hash, and clears it on dead letter and expiry', async () => {
  const now = new Date(Date.now() + 60_000);
  const { clan } = await member();
  await syncClan(undefined, { pbs: { vorkath: 60, ...setA } });
  expect((await drainClans(now)).delivered).toBe(3);
  const rows = await events();
  const delivered = rows.find(row => row.type === 'pb.reported')!;
  expect(delivered).toMatchObject({ status: 'delivered', data: { validated: false, pbs: [], preciseTiming: true } });
  expect(rows.find(row => row.type === 'pb.updated')!.data).toMatchObject({ pbs: [{ boss: 'vorkath' }] });
  expect(await hashOf()).not.toBeNull();

  status = 500;
  await db.delete(clanEvents);
  await syncClan(undefined, { pbs: { vorkath: 60, ...setB } });
  let at = now;
  for (let n = 1; n <= 8; n++) {
    await drainClans(at, { random: () => 0.5 });
    const [row] = await reported();
    if (n < 8) {
      expect((row.data as { pbs: unknown[] }).pbs).toHaveLength(3);
      at = new Date(+row.nextAttemptAt! + 1);
    }
  }
  expect(await reported()).toMatchObject([{ status: 'dead_letter', data: { pbs: [] } }]);
  expect(await hashOf()).toBeNull();
  await db.update(clans).set({ retryAfter: null, consecutiveFailures: 0 }).where(eq(clans.id, clan.id));

  await db.delete(clanEvents);
  await syncClan(undefined, { pbs: { vorkath: 60, ...setA } });
  expect(await reported()).toHaveLength(1);
  const [fresh] = await reported();
  const later = new Date(+fresh.occurredAt + 72 * hour);
  await drainClans(later, { background: true });
  expect(await reported()).toMatchObject([{ status: 'dead_letter', lastError: 'expired', data: { pbs: [] } }]);
  expect(await hashOf()).toBeNull();
  await syncClan(undefined, { pbs: { vorkath: 59, ...setA } });
  expect(await reported()).toHaveLength(2);
}, 30000);

it('expires only pb.reported while forwarding is off and sends nothing', async () => {
  vi.stubEnv('CRON_SECRET', 'test-only');
  await member();
  await syncClan(undefined, { pbs: { vorkath: 60, ...setA } });
  const [report] = await reported();
  vi.stubEnv('CLAN_FORWARDING_ENABLED', 'false');
  const at = new Date(+report.occurredAt + 72 * hour);
  expect(await drainClans(new Date(+at - 1))).toMatchObject({ expired: 0 });
  expect((await reported())[0].status).toBe('pending');
  expect(await drainClans(at)).toEqual({ delivered: 0, failed: 0, deadLettered: 0, expired: 1, pruned: 0 });
  expect(await reported()).toMatchObject([{ status: 'dead_letter', lastError: 'expired', data: { pbs: [] } }]);
  expect(await hashOf()).toBeNull();
  expect((await events()).find(row => row.type === 'pb.updated')!.status).toBe('pending');
  expect(calls).toEqual([]);
  const res = await app.request('/api/internal/clan-deliveries/drain', { headers: { Authorization: 'Bearer test-only' } });
  expect(await res.json()).toEqual({ ok: true, skipped: 'disabled' });
});

it('validates the new request fields and counts key names once per sync', async () => {
  const many = Object.fromEntries(Array.from({ length: 501 }, (_, i) => [`k${i}`, 10]));
  const tooMany = await syncClan(undefined, { rawPbs: many });
  expect(tooMany.status).toBe(400);
  expect(await tooMany.json()).toEqual({ error: 'rawPbs must contain at most 500 keys' });
  expect(await db.select().from(personalBests)).toEqual([]);
  expect(await db.select().from(untrackedPbKeys)).toEqual([]);

  const { clan } = await createClan('alpha', url, undefined, true).then(clan => ({ clan }));
  const res = await syncClan(clan.code, { pbs: { vorkath: 68.4, ...setA }, rawPbs: [1], preciseTiming: 'yes' });
  expect(res.status).toBe(200);
  expect(await reported()).toHaveLength(1);
  await syncClan(undefined, { pbs: { vorkath: 60, ...setA }, rawPbs: { tempoross: 300, zalcano: 50 }, preciseTiming: 'yes' });
  const keys = Object.fromEntries((await db.select().from(untrackedPbKeys)).map(row => [row.key, row.seenCount]));
  expect(keys).toEqual({ tempoross: 2, brutus: 2, 'mad angel': 2, zalcano: 1 });
  expect((await reported())[0].data).toMatchObject({ preciseTiming: null });
  expect(JSON.stringify((await reported())[0].data)).not.toContain('zalcano');

  const mismatch = await syncClan(undefined, { installSecret: 'another-install-secret', pbs: { vorkath: 50, ...setA } });
  expect(mismatch.status).toBe(409);
  expect((await db.select().from(untrackedPbKeys)).every(row => row.seenCount <= 2)).toBe(true);
  expect((await db.select().from(untrackedPbKeys)).find(row => row.key === 'tempoross')!.seenCount).toBe(2);
});
