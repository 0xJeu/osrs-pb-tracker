import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runClanCommand } from '../scripts/clan-admin.js';
import { verifyPbTrackerWebhook } from '../scripts/fake-clan-receiver.js';
import { db } from '../src/db/client.js';
import { clanEvents, clans } from '../src/db/schema.js';
import * as delivery from '../src/lib/clanDelivery.js';
import { clanRequest, createClan, syncClan } from './clanFixtures.js';

const { drainClans } = delivery;
const now = new Date('2026-12-13T18:04:05.123Z');
const hour = 3600_000;
type Received = { id: string; signature: string; timestamp: string; raw: string };
let calls: Received[];
let url: string;
let status: number;
let server: ReturnType<typeof createServer>;

beforeEach(async () => {
  vi.spyOn(delivery, 'scheduleClanDrain').mockImplementation(() => {});
  calls = [];
  status = 204;
  server = createServer(async (req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    for await (const chunk of req) raw += chunk;
    calls.push({
      id: String(req.headers['webhook-id']),
      signature: String(req.headers['webhook-signature']),
      timestamp: String(req.headers['webhook-timestamp']),
      raw,
    });
    if (status) res.writeHead(status, { Location: url }).end();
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

async function queue(clanId: number) {
  const id = randomUUID();
  await db.insert(clanEvents).values({
    id, clanId, type: 'webhook.test', data: { message: 'PB Tracker webhook test' },
    occurredAt: now, status: 'pending', nextAttemptAt: now,
  });
  return id;
}

async function event(id: string) {
  return (await db.select().from(clanEvents).where(eq(clanEvents.id, id)))[0];
}

async function breaker(id: number) {
  return (await db.select().from(clans).where(eq(clans.id, id)))[0];
}

function valid(call: Received, secret: string, at = now) {
  return verifyPbTrackerWebhook(secret, call, call.raw, Math.floor(+at / 1000));
}

it('delivers one signature with the current secret and resets the breaker', async () => {
  const clan = await createClan('abc', url);
  await db.update(clans).set({ consecutiveFailures: 3, retryAfter: now }).where(eq(clans.id, clan.id));
  const id = await queue(clan.id);
  expect((await drainClans(now)).delivered).toBe(1);
  expect(calls).toHaveLength(1);
  expect(calls[0].id).toBe(id);
  expect(calls[0].signature).toMatch(/^v1,[^ ,]+$/);
  expect(valid(calls[0], clan.signingSecret)).toBe(true);
  expect(await event(id)).toMatchObject({ status: 'delivered', deliveredAt: now });
  expect(await breaker(clan.id)).toMatchObject({ consecutiveFailures: 0, retryAfter: null });
  const secret = await runClanCommand(['rotate-signing-secret', '--slug', clan.slug], now);
  await queue(clan.id);
  await drainClans(now);
  expect(calls[1].signature).toMatch(/^v1,[^ ,]+$/);
  expect(valid(calls[1], secret)).toBe(true);
  expect(valid(calls[1], clan.signingSecret)).toBe(false);
}, 20000);

it('opens the breaker on 500, skips the backlog and lets one probe through', async () => {
  status = 500;
  const clan = await createClan('abc', url);
  const id = await queue(clan.id);
  await drainClans(now, { random: () => 0.5 });
  const retryAfter = new Date(+now + 60000);
  expect(await event(id)).toMatchObject({
    status: 'pending', attemptCount: 1, nextAttemptAt: retryAfter, lastHttpStatus: 500, lastError: 'http_status',
  });
  expect((await breaker(clan.id)).retryAfter).toEqual(retryAfter);
  await queue(clan.id);
  await drainClans(new Date(+now + 30000));
  expect(calls).toHaveLength(1);
  status = 200;
  await drainClans(retryAfter);
  expect(calls).toHaveLength(2);
  expect(calls[1].id).toBe(id);
  expect(valid(calls[1], clan.signingSecret, retryAfter)).toBe(true);
  expect(calls[1].timestamp).toBe(String(Math.floor(+retryAfter / 1000)));
}, 20000);

it('dead-letters the eighth failure and redelivers the same id with a fresh timestamp', async () => {
  status = 500;
  const clan = await createClan('abc', url);
  const id = await queue(clan.id);
  let at = now;
  for (let n = 1; n <= 8; n++) {
    await drainClans(at, { random: () => 0.5 });
    const row = await event(id);
    expect(row.attemptCount).toBe(n);
    if (n < 8) at = new Date(+row.nextAttemptAt! + 1);
    else expect(row.status).toBe('dead_letter');
  }
  status = 204;
  const response = await clanRequest(clan.apiKey, '/events/redeliver', 'POST', { allDeadLetters: true });
  expect(await response.json()).toEqual({ requeued: 1 });
  const row = await event(id);
  expect(row).toMatchObject({ status: 'pending', attemptCount: 0 });
  expect(await breaker(clan.id)).toMatchObject({ consecutiveFailures: 0, retryAfter: null });
  await drainClans(row.nextAttemptAt!, { background: true });
  expect((await event(id)).status).toBe('delivered');
  expect(calls[8].id).toBe(id);
  expect(valid(calls[8], clan.signingSecret, row.nextAttemptAt!)).toBe(true);
}, 30000);

it('expires before background delivery at 72 hours but allows explicit redelivery', async () => {
  const clan = await createClan('abc', url);
  const id = await queue(clan.id);
  const at = new Date(+now + 72 * hour);
  await db.update(clanEvents).set({ nextAttemptAt: at });
  expect((await drainClans(new Date(+at - 1), { background: true })).expired).toBe(0);
  expect((await drainClans(at, { background: true })).expired).toBe(1);
  expect(calls).toEqual([]);
  expect(await event(id)).toMatchObject({ status: 'dead_letter', lastError: 'expired', attemptCount: 0 });
  await clanRequest(clan.apiKey, '/events/redeliver', 'POST', { eventIds: [id] });
  const retry = (await event(id)).nextAttemptAt!;
  expect((await drainClans(new Date(Math.max(+retry, +at)), { background: true })).delivered).toBe(1);
  expect(calls.map(call => call.id)).toEqual([id]);
}, 15000);

it('keeps a redelivered old event retryable for 72 hours from the requeue', async () => {
  const clan = await createClan('abc', url);
  const id = await queue(clan.id);
  await db.update(clanEvents).set({
    occurredAt: new Date(Date.now() - 96 * hour), status: 'dead_letter', deadLetteredAt: new Date(Date.now() - 24 * hour),
  });
  await clanRequest(clan.apiKey, '/events/redeliver', 'POST', { eventIds: [id] });
  status = 502;
  const first = (await event(id)).nextAttemptAt!;
  await drainClans(first, { random: () => 0.5 });
  expect(await event(id)).toMatchObject({ status: 'pending', attemptCount: 1 });
  status = 204;
  expect((await drainClans((await event(id)).nextAttemptAt!)).delivered).toBe(1);
  expect((await event(id)).status).toBe('delivered');
}, 20000);

it('expires a redelivered event 72 hours after the requeue, even between retries', async () => {
  status = 502;
  const clan = await createClan('abc', url);
  const id = await queue(clan.id);
  await db.update(clanEvents).set({ status: 'dead_letter', deadLetteredAt: now });
  await clanRequest(clan.apiKey, '/events/redeliver', 'POST', { eventIds: [id] });
  const requeuedAt = (await event(id)).nextAttemptAt!;
  await drainClans(new Date(+requeuedAt + 71 * hour));
  expect((await event(id)).status).toBe('pending');
  expect((await drainClans(new Date(+requeuedAt + 72 * hour))).expired).toBe(1);
  expect(await event(id)).toMatchObject({ status: 'dead_letter', lastError: 'expired' });
}, 20000);

it.each(['a webhook test', 'a new webhook URL'])('lifts the delivery pause after %s', async (action) => {
  const clan = await createClan('abc', url);
  await db.update(clans).set({ consecutiveFailures: 8, retryAfter: new Date(Date.now() + 24 * hour) });
  if (action === 'a webhook test') {
    expect((await clanRequest(clan.apiKey, '/webhook/test', 'POST')).status).toBe(202);
  } else {
    await runClanCommand(['set-webhook', '--slug', clan.slug, '--url', url], new Date());
    await queue(clan.id);
    await db.update(clanEvents).set({ occurredAt: new Date(), nextAttemptAt: new Date() });
  }
  expect(await breaker(clan.id)).toMatchObject({ consecutiveFailures: 0, retryAfter: null });
  expect((await drainClans(new Date(Date.now() + 1000))).delivered).toBe(1);
  expect(calls).toHaveLength(1);
}, 20000);

it('does not follow a redirect', async () => {
  status = 302;
  const id = await queue((await createClan('abc', url)).id);
  await drainClans(now);
  expect(calls).toHaveLength(1);
  expect((await event(id)).lastError).toBe('redirect_not_followed');
}, 10000);

it('a hanging receiver times out in the drain while the authorized sync returns separately', async () => {
  status = 0;
  const clan = await createClan('abc', url);
  let task: ReturnType<typeof drainClans> | undefined;
  let finished = false;
  vi.mocked(delivery.scheduleClanDrain).mockImplementation(at => {
    task = drainClans(at, { background: true, timeoutMs: 200 }).finally(() => { finished = true; });
  });
  const response = await syncClan(clan.code);
  expect(response.status).toBe(200);
  expect(finished).toBe(false);
  expect(await task).toMatchObject({ failed: 1 });
  expect(calls).toHaveLength(1);
  expect((await event(calls[0].id)).lastError).toBe('timeout');
}, 20000);

it('blocks loopback on Vercel and private DNS results at connect time', async () => {
  const local = await queue((await createClan('abc', url)).id);
  const remote = await queue((await createClan('def', 'https://bot.example.com/hook')).id);
  vi.stubEnv('VERCEL', '1');
  const lookup = vi.fn(async () => [{ address: '10.0.0.5', family: 4 }]);
  await drainClans(now, { lookup });
  expect(lookup).toHaveBeenCalledWith('bot.example.com');
  expect((await event(local)).lastError).toBe('blocked_address');
  expect((await event(remote)).lastError).toBe('blocked_address');
  expect(calls).toHaveLength(0);
}, 15000);

it('stores pull-only events without attempting delivery', async () => {
  const clan = await createClan('abc');
  expect((await syncClan(clan.code)).status).toBe(200);
  const [row] = await db.select().from(clanEvents);
  expect(row.status).toBe('stored');
  await drainClans(row.occurredAt);
  expect((await event(row.id)).attemptCount).toBe(0);
  expect(calls).toHaveLength(0);
}, 15000);

it('leaves a live lease alone and reclaims it only after its deadline', async () => {
  const clan = await createClan('abc', url);
  const id = await queue(clan.id);
  const lockedUntil = new Date(+now + 30000);
  await db.update(clanEvents).set({ status: 'in_flight', lockedUntil }).where(eq(clanEvents.id, id));
  expect((await drainClans(lockedUntil)).delivered).toBe(0);
  expect((await drainClans(new Date(+lockedUntil + 1))).delivered).toBe(1);
  expect(calls).toHaveLength(1);
  expect((await event(id)).lockedUntil).toBeNull();
}, 15000);

it('makes no requests and warns just once without the signing master key', async () => {
  const first = await queue((await createClan('abc', url)).id);
  const second = await queue((await createClan('def', url)).id);
  vi.stubEnv('CLAN_WEBHOOK_SIGNING_MASTER_KEY', undefined);
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  await drainClans(now);
  expect(warn).toHaveBeenCalledTimes(1);
  expect((await event(first)).lastError).toBe('not_configured');
  expect((await event(second)).lastError).toBe('not_configured');
  expect(calls).toHaveLength(0);
}, 15000);
