import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { app } from '../src/app.js';
import { db } from '../src/db/client.js';
import { clanEvents, clanMemberships, clans } from '../src/db/schema.js';
import * as auth from '../src/lib/clanApi.js';
import * as delivery from '../src/lib/clanDelivery.js';
import { clanRequest, createClan, syncClan } from './clanFixtures.js';

beforeEach(() => {
  vi.spyOn(delivery, 'scheduleClanDrain').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

it('keeps clan traffic private and rejects disabled, invalid and suspended requests', async () => {
  const clan = await createClan('alpha');
  const missing = await app.request('/api/clan/v1/me', { headers: { Origin: 'https://example.org' } });
  expect(missing.status).toBe(401);
  expect(missing.headers.get('cache-control')).toBe('no-store');
  expect(missing.headers.has('access-control-allow-origin')).toBe(false);
  expect((await clanRequest('bad', '/me')).status).toBe(401);
  expect((await clanRequest(`pbtk_${clan.id}_${'x'.repeat(43)}`, '/me')).status).toBe(401);
  const me = await clanRequest(clan.apiKey, '/me');
  expect(me.headers.get('cache-control')).toBe('no-store');
  expect(me.headers.has('access-control-allow-origin')).toBe(false);
  expect(await me.json()).toMatchObject({ slug: 'alpha', status: 'active', memberCount: 0 });
  for (const path of ['/events/redeliver', '/webhook/test']) {
    expect((await clanRequest(clan.apiKey, path, 'POST')).status).toBe(409);
  }
  await db.update(clans).set({ status: 'suspended' }).where(eq(clans.id, clan.id));
  const suspended = await clanRequest(clan.apiKey, '/me');
  expect(suspended.status).toBe(403);
  expect(await suspended.json()).toMatchObject({ code: 'CLAN_SUSPENDED' });
  vi.stubEnv('CLAN_FORWARDING_ENABLED', 'false');
  const disabled = await clanRequest(clan.apiKey, '/me');
  expect(disabled.status).toBe(503);
  expect(await disabled.json()).toMatchObject({ code: 'DISABLED' });
}, 30000);

it('paginates only active members and isolates logs and removal by clan', async () => {
  const a = await createClan('alpha');
  const b = await createClan('bravo');
  const join = async (code: string, accountHash: string) =>
    (await (await syncClan(code, { accountHash, pbs: { Vorkath: 90 } })).json()).playerId;
  const first = await join(a.code, 'alpha-one');
  const other = await join(b.code, 'bravo-one');
  const last = await join(a.code, 'alpha-two');
  const page = await (await clanRequest(a.apiKey, '/members?limit=1')).json();
  expect(page).toMatchObject({
    members: [{ playerId: first, joinedVia: 'clan_code', pbs: [{ boss: 'vorkath', timeSeconds: 90 }] }],
    nextAfter: first,
  });
  const next = await (await clanRequest(a.apiKey, `/members?after=${first}`)).json();
  expect(next).toMatchObject({ members: [{ playerId: last }], nextAfter: null });
  const { events } = await (await clanRequest(a.apiKey, '/events')).json();
  expect(events.map((item: { clan: { slug: string } }) => item.clan.slug)).toEqual(['alpha', 'alpha']);
  expect((await clanRequest(a.apiKey, `/members/${other}`, 'DELETE')).status).toBe(404);
  expect((await clanRequest(a.apiKey, `/members/${first}`, 'DELETE')).status).toBe(200);
  const [removed] = await db.select().from(clanMemberships).where(eq(clanMemberships.playerId, first));
  expect(removed).toMatchObject({ status: 'removed', leftReason: 'removed_by_clan' });
  expect(await (await clanRequest(a.apiKey, '/members')).json()).toMatchObject({ members: [{ playerId: last }] });
}, 60000);

it('serves the same envelope the sender posts and filters the event cursor', async () => {
  const { apiKey } = await createClan('alpha', 'https://example.org/hook');
  const response = await clanRequest(apiKey, '/webhook/test', 'POST');
  expect(response.status).toBe(202);
  const { eventId } = await response.json();
  expect(delivery.scheduleClanDrain).toHaveBeenCalledOnce();
  let sent;
  await delivery.drainClans(new Date(), {
    send: async (_, body) => {
      sent = JSON.parse(body);
      return { status: 200, error: null };
    },
  });
  const { events } = await (await clanRequest(apiKey, '/events?after=0&status=delivered')).json();
  const [{ delivery: state, ...envelope }] = events;
  expect(envelope).toEqual(sent);
  expect(envelope).toMatchObject({ id: eventId, type: 'webhook.test', schemaVersion: 1 });
  expect(state).toMatchObject({ status: 'delivered', attempts: 1, lastHttpStatus: 200 });
  expect(await (await clanRequest(apiKey, `/events?after=${envelope.sequence}`)).json())
    .toEqual({ events: [], nextAfter: null });
}, 30000);

it('limits redelivery to the oldest 500 own dead letters and accepts specific ids', async () => {
  const a = await createClan('alpha', 'https://example.org/hook');
  const b = await createClan('bravo');
  const row = (clanId: number, status = 'dead_letter') => ({
    id: randomUUID(), clanId, type: 'webhook.test', data: {}, occurredAt: new Date(), status,
  });
  const dead = Array.from({ length: 501 }, () => row(a.id));
  const foreign = row(b.id);
  const delivered = row(a.id, 'delivered');
  await db.insert(clanEvents).values([...dead, foreign, delivered]);
  const replay = (body: unknown) => clanRequest(a.apiKey, '/events/redeliver', 'POST', body);
  expect(await (await replay({ allDeadLetters: true })).json()).toEqual({ requeued: 500 });
  const remaining = await db.select().from(clanEvents).where(eq(clanEvents.status, 'dead_letter'));
  expect(remaining.map((r) => r.id).sort()).toEqual([dead[500].id, foreign.id].sort());
  expect(await (await replay({ eventIds: [dead[500].id, foreign.id, delivered.id] })).json())
    .toEqual({ requeued: 1 });
  expect(delivery.scheduleClanDrain).toHaveBeenCalledTimes(2);
  for (const body of [{}, { eventIds: ['bad'] }, { eventIds: dead.map((r) => r.id) }]) {
    expect((await replay(body)).status).toBe(400);
  }
  for (const path of ['/members?after=-1', '/members?limit=101', '/events?status=bad', '/events?limit=501']) {
    expect((await clanRequest(a.apiKey, path)).status).toBe(400);
  }
}, 30000);

it('rejects the 21st roster request and excess failures before the database lookup', async () => {
  const { apiKey } = await createClan('alpha');
  for (let i = 0; i < 20; i++) expect((await clanRequest(apiKey, '/members')).status).toBe(200);
  const lookup = vi.spyOn(auth, 'lookupClanKey');
  expect((await clanRequest(apiKey, '/members')).status).toBe(429);
  for (let i = 0; i < 30; i++) expect((await clanRequest('bad', '/me')).status).toBe(401);
  expect((await clanRequest(`pbtk_1_${'x'.repeat(43)}`, '/me')).status).toBe(429);
  expect(lookup).not.toHaveBeenCalled();
}, 60000);
