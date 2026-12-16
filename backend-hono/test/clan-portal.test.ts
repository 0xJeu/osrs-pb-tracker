import { once } from 'node:events';
import { createServer, type RequestListener } from 'node:http';
import { eq } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';
import { runClanCommand } from '../scripts/clan-admin.js';
import { verifyPbTrackerWebhook } from '../scripts/fake-clan-receiver.js';
import { app } from '../src/app.js';
import { db } from '../src/db/client.js';
import { clanCodes, clanEvents, clanMemberships, clanRequests, clans } from '../src/db/schema.js';
import { normalizeCode } from '../src/lib/clanCode.js';
import { drainClans } from '../src/lib/clanDelivery.js';
import { ownerKey } from '../src/lib/clanPortalAuth.js';
import { signingSecret } from '../src/lib/clanTransport.js';
import { hashSecret } from '../src/lib/secret.js';
import { isSharedRateLimited } from '../src/lib/sharedRateLimit.js';
import { clanRequest, syncClan } from './clanFixtures.js';
import { admin, json, login, portal, register, request } from './portalFixtures.js';

async function localHost(listener: RequestListener, run: (url: string) => Promise<void>) {
  const server = createServer(listener);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected loopback address');
    await run('http://127.0.0.1:' + address.port + '/hook');
  } finally {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  }
}

it('reserves a group without provisioning, caps attempts and limits the pending queue', async () => {
  const first = await json(request(), 201);
  expect(first.ownerKey).toMatch(/^pbto_\d+_[\w-]{43}$/);
  const rows = await db.select().from(clanRequests);
  expect(rows).toMatchObject([{ ownerKeyHash: hashSecret(first.ownerKey), womGroupId: 1555, clanId: null }]);
  expect(JSON.stringify(rows)).not.toContain(first.ownerKey);
  expect(await db.select().from(clans)).toEqual([]);
  expect(await db.select().from(clanCodes)).toEqual([]);
  await json(request(), 409, 'WOM_GROUP_TAKEN');
  await json(request(2, 'Bad\u0000name'), 400, 'INVALID_NAME');
  await json(request(3), 429, 'RATE_LIMITED');
  await json(request(0, 'Valid', 'other'), 400, 'INVALID_WOM_URL');
  await db.insert(clanRequests).values(Array.from({ length: 19 }, (_, i) => ({
    name: 'Waiting', womGroupId: i + 1, createdAt: new Date(), ownerKeyHash: hashSecret(ownerKey(i + 1)),
  })));
  await json(request(100, 'Full', 'other'), 429, 'PENDING_LIMIT');
}, 60000);

it('limits only failed logins and scopes the pending session cookie', async () => {
  const first = await json(request(), 201);
  const failure = await json(login('bad'), 401, 'UNAUTHORIZED');
  expect(await json(login(ownerKey(first.requestId)), 401)).toEqual(failure);
  expect(await json(login(ownerKey(2147483647)), 401)).toEqual(failure);
  for (let i = 3; i < 10; i++) await json(login('bad'), 401);
  await json(login(first.ownerKey), 429, 'RATE_LIMITED');
  const res = await login(first.ownerKey, 'second');
  expect(res.status).toBe(200);
  const header = res.headers.get('set-cookie')!;
  for (const part of ['pb_clan_portal=', 'Max-Age=604800', 'Path=/api/portal', 'HttpOnly', 'SameSite=Strict']) {
    expect(header).toContain(part);
  }
  expect(header).not.toContain('Secure');
  const cookie = header.split(';')[0];
  expect(await json(portal('/session', 'GET', undefined, cookie))).toMatchObject({ request: { status: 'pending' }, clan: null });
  await json(portal('/clan', 'GET', undefined, cookie), 404, 'CLAN_NOT_FOUND');
  vi.stubEnv('NODE_ENV', 'production');
  expect((await login(first.ownerKey, 'second')).headers.get('set-cookie')).toContain('Secure');
  expect((await portal('/logout', 'POST', undefined, cookie)).headers.get('set-cookie')).toContain('Max-Age=0');
}, 60000);

it('exposes only owner credentials, retires codes and respects admin suspensions', async () => {
  const a = await register();
  const { id, code } = await a.approve();
  const { clan } = await json(a.call('/clan'));
  expect(clan).toMatchObject({ code, signingSecret: signingSecret(id, 1) });
  expect(JSON.stringify(clan)).not.toMatch(/hash|pbtk_/i);
  const rotate = async () => (await json(a.call('/clan/rotate-api-key', 'POST'))).apiKey;
  const key = await rotate();
  expect(key.startsWith('pbtk_' + id + '_')).toBe(true);
  await json(clanRequest(key, '/me'));
  await rotate();
  await json(clanRequest(key, '/me'), 401, 'UNAUTHORIZED');
  const next = (await json(a.call('/clan/rotate-code', 'POST'))).code;
  expect(next).not.toBe(code);
  expect(await db.select().from(clanCodes).where(eq(clanCodes.code, normalizeCode(code)!)))
    .toMatchObject([{ status: 'retired' }]);
  expect(await json(a.call('/clan/rotate-signing-secret', 'POST'))).toEqual({ signingSecret: signingSecret(id, 2) });
  expect((await json(a.call('/clan/pause', 'POST'))).clan).toMatchObject({ status: 'suspended', suspendedBy: 'owner' });
  expect((await json(syncClan(next))).clan.status).toBe('clan_unavailable');
  expect((await json(a.call('/clan/unpause', 'POST'))).clan.status).toBe('active');
  await json(admin('/' + id + '/suspend'));
  for (const action of ['pause', 'unpause']) await json(a.call('/clan/' + action, 'POST'), 409, 'ADMIN_SUSPENDED');
  expect((await json(admin('/' + id + '/unsuspend'))).clan.suspendedBy).toBeNull();
}, 60000);

it('shares signed delivery, event and roster operations while isolating clans', async () => {
  const a = await register();
  const b = await register(222, 'Second');
  const first = await a.approve();
  await b.approve();
  const { apiKey } = await json(a.call('/clan/rotate-api-key', 'POST'));
  const verified: string[] = [];
  await localHost(async (req, res) => {
    let raw = '';
    req.setEncoding('utf8');
    for await (const chunk of req) raw += chunk;
    const headers = { id: String(req.headers['webhook-id']), timestamp: String(req.headers['webhook-timestamp']),
      signature: String(req.headers['webhook-signature']) };
    if (verifyPbTrackerWebhook(signingSecret(first.id, 1), headers, raw, Math.floor(Date.now() / 1000))) {
      verified.push(JSON.parse(raw).type);
    }
    res.writeHead(204).end();
  }, async webhookUrl => {
    await json(a.call('/clan', 'PATCH', { webhookUrl: 'invalid' }), 400, 'INVALID_WEBHOOK_URL');
    await json(a.call('/clan/test', 'POST'), 409, 'NO_WEBHOOK_URL');
    for (const owner of [a, b]) await json(owner.call('/clan', 'PATCH', { webhookUrl }));
    vi.stubEnv('CLAN_FORWARDING_ENABLED', 'false');
    for (const path of ['test', 'events/redeliver']) await json(a.call('/clan/' + path, 'POST'), 409, 'FORWARDING_DISABLED');
    expect(await db.select().from(clanEvents)).toEqual([]);
    vi.stubEnv('CLAN_FORWARDING_ENABLED', 'true');
    const { eventId } = await json(a.call('/clan/test', 'POST'), 202);
    await drainClans(new Date());
    expect(verified).toEqual(['webhook.test']);
    expect(await json(a.call('/clan/events'))).toEqual(await json(clanRequest(apiKey, '/events')));
    await db.update(clanEvents).set({ status: 'dead_letter' }).where(eq(clanEvents.id, eventId));
    const body = { eventIds: [eventId] };
    expect(await json(b.call('/clan/events/redeliver', 'POST', body))).toEqual({ requeued: 0 });
    expect(await json(a.call('/clan/events/redeliver', 'POST', body))).toEqual({ requeued: 1 });
    await db.update(clanEvents).set({ status: 'dead_letter' }).where(eq(clanEvents.id, eventId));
    expect(await json(clanRequest(apiKey, '/events/redeliver', 'POST', body))).toEqual({ requeued: 1 });
    await json(syncClan(first.code));
    const { members } = await json(a.call('/clan/members'));
    expect(members).toHaveLength(1);
    const path = '/clan/members/' + members[0].playerId;
    await json(b.call(path, 'DELETE'), 404, 'MEMBER_NOT_FOUND');
    await json(a.call(path, 'DELETE'));
    expect(await db.select().from(clanMemberships)).toMatchObject([{ status: 'removed', leftReason: 'removed_by_clan' }]);
  });
}, 60000);

it('only maps verified URLs, rejects redirects and bounds challenge reads', async () => {
  const a = await register();
  const b = await register(222, 'Second');
  await a.approve();
  await b.approve();
  const paths: string[] = [];
  let status = 200;
  let body = 'wrong';
  await localHost((req, res) => {
    paths.push(req.method + ' ' + req.url);
    res.writeHead(status, { Location: '/redirect' }).end(body);
  }, async url => {
    const claim = '/clan/legacy-url';
    const verify = () => a.call(claim + '/verify', 'POST');
    const { challenge, wellKnownUrl } = await json(a.call(claim, 'POST', { url }));
    const path = '/.well-known/pb-tracker-clan-challenge.txt';
    expect(wellKnownUrl).toBe(new URL(url).origin + path);
    await json(b.call(claim, 'POST', { url }), 409, 'LEGACY_URL_TAKEN');
    const sync = async (seconds: number) => (await json(syncClan(undefined, {
      legacyClanUrl: url, pbs: { vorkath: seconds },
    }))).clan.status;
    expect(await sync(68)).toBe('legacy_url_unrecognized');
    for (status of [200, 404, 302, 200]) {
      if (paths.length === 3) body = challenge + ' '.repeat(1024);
      expect((await json(verify(), 422, 'CHALLENGE_NOT_FOUND')).observedStatus).toBe(status);
    }
    body = challenge + '\n';
    expect(await json(verify())).toEqual({ verified: true });
    expect(await sync(67)).toBe('member');
    await json(verify(), 429, 'RATE_LIMITED');
    expect(paths).toEqual(Array(5).fill('GET ' + path));
    await json(a.call(claim, 'DELETE'));
  });
}, 60000);

it('limits each signed request id separately at the endpoint boundaries', async () => {
  const a = await register();
  const b = await register(222, 'Second');
  let challenge = '';
  await localHost((req, res) => res.end(challenge), async url => {
    for (const owner of [a, b]) {
      await owner.approve();
      await json(owner.call('/clan', 'PATCH', { webhookUrl: url }));
    }
    challenge = (await json(a.call('/clan/legacy-url', 'POST', { url }))).challenge;
    const buckets: [string, number, string, string, number, unknown?][] = [
      ['test', 6, '/test', 'POST', 202],
      ['redeliver', 6, '/events/redeliver', 'POST', 200, { allDeadLetters: true }],
      ['verify', 5, '/legacy-url/verify', 'POST', 200],
      ['members', 20, '/members', 'GET', 200],
      ['events', 60, '/events', 'GET', 200],
      ['shared', 120, '', 'GET', 200],
    ];
    for (const [bucket, limit, path, method, status, body] of buckets) {
      // PATCH and claim have already used two shared slots.
      for (let i = bucket === 'shared' ? 2 : 0; i < limit - 1; i++) {
        await isSharedRateLimited(`portal:clan:${a.requestId}:${bucket}`, Date.now(), limit);
      }
      await json(a.call('/clan' + path, method, body), status);
      await json(a.call('/clan' + path, method, body), 429, 'RATE_LIMITED');
      if (bucket === 'verify') {
        challenge = (await json(b.call('/clan/legacy-url', 'POST', { url: url + '2' }))).challenge;
      }
      await json(b.call('/clan' + path, method, body), status);
    }
  });
}, 60000);

it('keeps deleted clans dark and reserved until restore or an eligible manual purge', async () => {
  const a = await register();
  const b = await register(222, 'Second');
  const { id, code, slug } = await a.approve();
  const { apiKey } = await json(a.call('/clan/rotate-api-key', 'POST'));
  const age = (days: number) => runClanCommand(['age-deleted', '--slug', slug, '--days', String(days)], new Date());
  const oversight = (action: string) => admin('/' + id + '/' + action);
  const remove = () => json(a.call('/clan', 'DELETE', { confirmSlug: slug }));
  const legacyClanUrl = 'https://legacy.example.org/hook';
  const newcomer = { accountHash: 'drive-new', displayName: 'New Player' };
  let calls = 0;
  await localHost((req, res) => { calls++; res.writeHead(204).end(); }, async webhookUrl => {
    await json(a.call('/clan', 'PATCH', { webhookUrl }));
    await json(admin('/' + id + '/legacy-url', 'PATCH', { url: legacyClanUrl }));
    await expect(age(1)).rejects.toThrow('not deleted');
    await json(oversight('purge'), 409, 'CLAN_NOT_DELETED');
    await json(a.call('/clan', 'DELETE', { confirmSlug: 'wrong' }), 400, 'CONFIRMATION_MISMATCH');
    expect((await json(syncClan(code))).clan.status).toBe('member');
    const pending = await db.select().from(clanEvents);
    expect(pending).toMatchObject([{ status: 'pending' }]);
    const { purgeAfter } = await remove();
    const [row] = await db.select().from(clans);
    expect(+new Date(purgeAfter) - +row.deletedAt!).toBe(30 * 86400000);
    expect((await json(syncClan(code, { pbs: { vorkath: 65 } }))).clan.status).toBe('clan_unavailable');
    expect((await json(syncClan(code, newcomer))).clan.status).toBe('clan_unavailable');
    expect((await json(syncClan(undefined, { legacyClanUrl, accountHash: 'drive-third', displayName: 'Third' })))
      .clan.status).toBe('legacy_url_unrecognized');
    expect(await db.select().from(clanMemberships)).toMatchObject([{ status: 'active' }]);
    expect(await db.select().from(clanEvents)).toEqual(pending);
    expect((await drainClans(new Date())).delivered).toBe(0);
    expect(calls).toBe(0);
    await json(clanRequest(apiKey, '/me'), 401, 'UNAUTHORIZED');
    await json(a.call('/clan'), 404, 'CLAN_NOT_FOUND');
    expect((await json(a.call('/session'))).request.status).toBe('deleted');
    for (const action of ['suspend', 'unsuspend']) await json(oversight(action), 409, 'CLAN_DELETED');
    for (const action of ['slug', 'legacy-url']) await json(admin('/' + id + '/' + action, 'PATCH'), 409, 'CLAN_DELETED');
    await json(request(), 409, 'WOM_GROUP_TAKEN');
    await json(admin('/requests/' + b.requestId + '/approve', 'POST', { slug }), 409, 'SLUG_TAKEN');
    const other = await b.approve();
    expect((await json(oversight('restore'))).clan.status).toBe('active');
    await json(oversight('restore'), 409, 'CLAN_NOT_DELETED');
    await json(clanRequest(apiKey, '/me'));
    await json(a.call('/clan'));
    expect((await json(syncClan(code, { ...newcomer, pbs: { vorkath: 64 } }))).clan.status).toBe('member');
    await drainClans(new Date());
    expect(calls).toBeGreaterThan(0);
    expect((await db.select().from(clanEvents).where(eq(clanEvents.id, pending[0].id)))[0].status).toBe('delivered');
    const again = await remove();
    expect((await json(oversight('purge'), 409, 'PURGE_TOO_EARLY')).purgeAfter).toBe(again.purgeAfter);
    await age(29);
    await json(oversight('purge'), 409, 'PURGE_TOO_EARLY');
    await age(2);
    vi.stubEnv('CRON_SECRET', 'portal-test-drain');
    expect(await json(app.request('/api/internal/clan-deliveries/drain', {
      headers: { Authorization: 'Bearer portal-test-drain' },
    }))).toEqual({ ok: true, delivered: 0, failed: 0, deadLettered: 0, expired: 0, pruned: 0 });
    expect(await db.select().from(clans)).toHaveLength(2);
    expect(await db.select().from(clanMemberships)).toHaveLength(2);
    expect(await db.select().from(clanEvents)).toHaveLength(2);
    expect(await json(oversight('purge'))).toEqual({ purged: true });
    expect(await db.select().from(clans)).toMatchObject([{ id: other.id }]);
    expect(await db.select().from(clanCodes)).toMatchObject([{ clanId: other.id }]);
    expect(await db.select().from(clanRequests)).toMatchObject([{ id: b.requestId }]);
    expect(await db.select().from(clanMemberships)).toEqual([]);
    expect(await db.select().from(clanEvents)).toEqual([]);
    await json(request(1555, 'Again', 'different'), 201);
  });
}, 120000);
