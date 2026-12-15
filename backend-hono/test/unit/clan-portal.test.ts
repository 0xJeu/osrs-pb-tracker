import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { app } from '../../src/app.js';
import {
  createSession, deriveSlug, ownerKey, parseOwnerKey, portalConfigured, sessionSeconds, verifySession, womGroup,
} from '../../src/lib/clanPortalAuth.js';
import { resetRateLimiter } from '../../src/lib/secret.js';
import { isSharedRateLimited } from '../../src/lib/sharedRateLimit.js';

const counter = vi.hoisted(() => ({ reads: 0 }));
vi.mock('../../src/db/client.js', () => ({
  db: new Proxy({}, { get() { counter.reads++; throw new Error('Unexpected DB access'); } }),
}));

// The app has captured the proxy. Leave later imports by the guarded DB
// suite's truncateAll hooks on the real test client.
vi.doUnmock('../../src/db/client.js');

const secret = Buffer.alloc(32, 1).toString('base64');
const invalid = [undefined, Buffer.alloc(31).toString('base64'), 'replace-with-' + secret, secret + '='];
beforeEach(() => {
  vi.stubEnv('CLAN_PORTAL_SESSION_SECRET', secret);
  vi.stubEnv('CLAN_WEBHOOK_SIGNING_MASTER_KEY', Buffer.alloc(32).toString('base64'));
  vi.stubEnv('SYNC_RATE_LIMIT_REDIS_ENABLED', 'false');
  resetRateLimiter();
});
afterEach(() => { vi.unstubAllEnvs(); });

it('parses only owner keys and derives valid slugs', () => {
  const key = ownerKey(42);
  expect(key).toMatch(/^pbto_\d+_[A-Za-z0-9_-]{43}$/);
  expect(parseOwnerKey(key)).toBe(42);
  for (const bad of [null, {}, '', key.slice(1), key + 'a', key.replace('42', '0'), ownerKey(2147483648)]) {
    expect(parseOwnerKey(bad)).toBeNull();
  }
  expect(deriveSlug('Clan Europe!')).toBe('clan-europe');
  expect(deriveSlug('!!')).toBeNull();
});

it('accepts group links and subpages only on the two group hosts', () => {
  for (const url of ['https://wiseoldman.net/groups/1555', 'http://wiseoldman.net/groups/1555/',
    ' https://www.wiseoldman.net/groups/1555/members', 'https://wiseoldman.net/groups/1555/hiscores?metric=overall',
    'https://WiseOldMan.net/groups/1555']) expect(womGroup(url), url).toBe(1555);
  for (const url of ['https://evil.example/groups/1555', 'https://wiseoldman.net.evil.example/groups/1555',
    'https://wiseoldman.net@evil.example/groups/1555', 'https://evil.example/?https://wiseoldman.net/groups/1',
    'https://wiseoldman.net/groups/abc', 'https://wiseoldman.net/groups/0', 'https://wiseoldman.net/groups/1555abc',
    'https://wiseoldman.net/groups/99999999999', 'https://wiseoldman.net/players/1555',
    'https://wiseoldman.net:8443/groups/1555', 'ftp://wiseoldman.net/groups/1555',
    'https://user@wiseoldman.net/groups/1', 'https://wiseoldman.net/groups/2147483648']) {
    expect(womGroup(url), url).toBeNull();
  }
});

it('authenticates every session field, expiry and signing key', () => {
  const now = new Date(0);
  const value = createSession(123, 4, now);
  expect(verifySession(value, now)).toEqual({ id: 123, epoch: 4 });
  expect(verifySession(value, new Date(sessionSeconds * 1000))).toBeNull();
  value.split('.').forEach((_, i) => {
    const parts = value.split('.');
    parts[i] = (parts[i][0] === '1' ? '2' : '1') + parts[i].slice(1);
    expect(verifySession(parts.join('.'), now)).toBeNull();
  });
  vi.stubEnv('CLAN_PORTAL_SESSION_SECRET', Buffer.alloc(32, 2).toString('base64'));
  expect(verifySession(value, now)).toBeNull();
});

async function check(endpoint: string, status: number, code: string, csrf = false, cookie = '') {
  const post = ['requests', 'login'].includes(endpoint);
  const response = await app.request('/api/portal/' + endpoint, {
    method: post ? 'POST' : 'GET',
    headers: { Origin: 'https://example.org', 'X-PBT-Portal': csrf ? '1' : '', cookie,
      'x-vercel-forwarded-for': 'test, proxy', 'x-forwarded-for': 'other' },
    body: post ? JSON.stringify({ ownerKey: 'bad' }) : undefined,
  });
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({ code });
  expect(response.headers.get('cache-control')).toBe('no-store');
  expect(response.headers.has('access-control-allow-origin')).toBe(false);
  expect(counter.reads).toBe(0);
}

it('stays dark before CSRF and database access if either secret is invalid', async () => {
  expect(portalConfigured()).toBe(true);
  for (const variable of ['CLAN_PORTAL_SESSION_SECRET', 'CLAN_WEBHOOK_SIGNING_MASTER_KEY']) {
    for (const value of invalid) {
      vi.stubEnv(variable, value);
      expect(portalConfigured()).toBe(false);
      for (const endpoint of ['requests', 'login', 'session', 'clan']) await check(endpoint, 503, 'NOT_CONFIGURED');
    }
    vi.stubEnv(variable, secret);
  }
});

it('enforces CSRF, IP limits and signatures ahead of database access', async () => {
  for (const endpoint of ['requests', 'login']) await check(endpoint, 403, 'CSRF');
  for (let i = 0; i < 10; i++) await check('login', 401, 'UNAUTHORIZED', true);
  await check('login', 429, 'RATE_LIMITED', true);
  for (let i = 0; i < 3; i++) await isSharedRateLimited('portal:requests:test', Date.now(), 3);
  await check('requests', 429, 'RATE_LIMITED', true);
  const bad = createSession(1, 1, new Date()).replace('v1.1.', 'v1.2.');
  await check('clan', 401, 'UNAUTHORIZED', false, 'pb_clan_portal=' + bad);
});

it('checks each owner bucket with the signed id before looking up the session', async () => {
  const now = new Date();
  const cookie = 'pb_clan_portal=' + createSession(42, 1, now);
  for (const [path, method, bucket, limit] of [
    ['', 'GET', 'shared', 120], ['/members', 'GET', 'members', 20], ['/events', 'GET', 'events', 60],
    ['/test', 'POST', 'test', 6], ['/events/redeliver', 'POST', 'redeliver', 6],
    ['/legacy-url/verify', 'POST', 'verify', 5],
  ] as const) {
    for (let i = 0; i < limit; i++) await isSharedRateLimited('portal:clan:42:' + bucket, +now, limit);
    const res = await app.request('/api/portal/clan' + path, { method, headers: { cookie, 'X-PBT-Portal': '1' } });
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ code: 'RATE_LIMITED' });
    expect(counter.reads).toBe(0);
  }
});

it('guards request decisions, purge and overrides with the recovery session', async () => {
  vi.stubEnv('RECOVERY_ADMIN_PASSWORD', 'portal-test-password');
  for (const [method, path] of [['GET', '/requests'], ['POST', '/requests/1/approve'],
    ['POST', '/requests/1/reject'], ['POST', '/requests/1/reset-owner-key'], ['POST', '/1/purge'],
    ['POST', '/1/restore'], ['PATCH', '/1/slug'], ['PATCH', '/1/legacy-url']]) {
    const res = await app.request('/api/admin/recovery/clans' + path, { method });
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ code: 'UNAUTHORIZED' });
    expect(counter.reads).toBe(0);
  }
});
