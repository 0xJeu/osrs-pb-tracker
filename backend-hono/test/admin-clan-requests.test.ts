import { expect, it, vi } from 'vitest';
import { db } from '../src/db/client.js';
import { clanCodes, clans } from '../src/db/schema.js';
import { clanRequest } from './clanFixtures.js';
import { admin, json, login, portal, register } from './portalFixtures.js';

it('lists safe canonical requests and makes a single atomic approval decision', async () => {
  const a = await register();
  const b = await register(1556);
  const list = await json(admin('/requests', 'GET'));
  expect(list.requests).toMatchObject([{ id: a.requestId, womUrl: 'https://wiseoldman.net/groups/1555' },
    { id: b.requestId }]);
  expect(JSON.stringify(list)).not.toMatch(/hash|pbto_/i);
  await json(admin('/requests?status=other', 'GET'), 400, 'INVALID_QUERY');
  const path = '/requests/' + a.requestId + '/approve';
  await json(admin(path, 'POST', { slug: '!' }), 400, 'INVALID_SLUG');
  const master = process.env.CLAN_WEBHOOK_SIGNING_MASTER_KEY;
  vi.stubEnv('CLAN_WEBHOOK_SIGNING_MASTER_KEY', '');
  await json(admin(path), 503, 'NOT_CONFIGURED');
  vi.stubEnv('CLAN_WEBHOOK_SIGNING_MASTER_KEY', master);
  const clan = await a.approve();
  expect(clan).toMatchObject({ slug: 'clan-europe', requestId: a.requestId, womGroupId: 1555, webhookUrl: null });
  expect(await db.select().from(clanCodes)).toMatchObject([{ status: 'active', clanId: clan.id }]);
  await json(admin(path), 409, 'REQUEST_NOT_PENDING');
  await json(admin('/requests/' + b.requestId + '/approve'), 409, 'SLUG_TAKEN');
  expect(await db.select().from(clans)).toHaveLength(1);
  expect((await json(admin('/requests', 'GET'))).requests).toMatchObject([{ id: b.requestId, status: 'pending' }]);
  await json(admin('/requests/' + b.requestId + '/reject'));
  expect((await json(b.call('/session'))).request.status).toBe('rejected');
  await json(admin('/requests/' + b.requestId + '/reset-owner-key'), 409, 'REQUEST_CLOSED');
  await json(admin('/requests/2147483647/reset-owner-key'), 404, 'REQUEST_NOT_FOUND');
  expect((await json(admin('/requests?status=all', 'GET'))).requests).toHaveLength(2);
}, 60000);

it.each([true, false])('invalidates the old key and session on reset (approved=%s)', async approved => {
  const a = await register();
  if (approved) await a.approve();
  const { ownerKey } = await json(admin('/requests/' + a.requestId + '/reset-owner-key'));
  expect(ownerKey).not.toBe(a.ownerKey);
  await json(a.call('/session'), 401, 'UNAUTHORIZED');
  await json(login(a.ownerKey), 401, 'UNAUTHORIZED');
  const res = await login(ownerKey);
  expect(res.status).toBe(200);
  const cookie = res.headers.get('set-cookie')!.split(';')[0];
  const view = await json(portal('/session', 'GET', undefined, cookie));
  expect(view.request.status).toBe(approved ? 'approved' : 'pending');
  if (approved) await json(portal('/clan', 'GET', undefined, cookie));
}, 60000);

it('renames a clan and transfers legacy ownership with verification', async () => {
  const a = await register();
  const b = await register(1556, 'Another');
  const first = await a.approve();
  const second = await b.approve();
  const { apiKey } = await json(a.call('/clan/rotate-api-key', 'POST'));
  const path = '/' + first.id;
  await json(admin(path + '/slug', 'PATCH', { slug: second.slug }), 409, 'SLUG_TAKEN');
  await json(admin(path + '/slug', 'PATCH', { slug: 'renamed' }));
  expect((await json(clanRequest(apiKey, '/me'))).slug).toBe('renamed');
  const url = 'https://bot.example.org/hook';
  await json(b.call('/clan/legacy-url', 'POST', { url }));
  const { clan } = await json(admin(path + '/legacy-url', 'PATCH', { url: url + '/' }));
  expect(clan).toMatchObject({ legacyUrl: url, legacyUrlVerifiedAt: expect.any(String) });
  expect((await json(b.call('/clan'))).clan).toMatchObject({ legacyUrl: null, legacyChallengePending: false });
  expect((await json(admin(path + '/legacy-url', 'PATCH', { url: null }))).clan.legacyUrl).toBeNull();
}, 60000);
