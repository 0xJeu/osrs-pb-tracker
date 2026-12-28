import { afterEach, beforeEach, expect, vi } from 'vitest';
import { app } from '../src/app.js';
import { createRecoveryAdminSession, RECOVERY_ADMIN_COOKIE } from '../src/lib/adminAuth.js';
import * as delivery from '../src/lib/clanDelivery.js';
import './clanFixtures.js';

beforeEach(() => {
  vi.stubEnv('RECOVERY_ADMIN_PASSWORD', 'portal-test-password');
  vi.stubEnv('CLAN_PORTAL_SESSION_SECRET', Buffer.alloc(32, 9).toString('base64'));
  vi.spyOn(delivery, 'scheduleClanDrain').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

export const adminBase = '/api/admin/recovery/clans';

export function portal(path: string, method = 'GET', body?: unknown, cookie = '', ip = 'owner') {
  return app.request('/api/portal' + path, {
    method, body: JSON.stringify(body),
    headers: { cookie, 'X-PBT-Portal': '1', 'Content-Type': 'application/json', 'x-vercel-forwarded-for': ip },
  });
}

export function admin(path: string, method = 'POST', body?: unknown) {
  return app.request(adminBase + path, {
    method, body: JSON.stringify(body),
    headers: { cookie: RECOVERY_ADMIN_COOKIE + '=' + createRecoveryAdminSession(), 'Content-Type': 'application/json' },
  });
}

export async function json(response: Response | Promise<Response>, status = 200, code?: string) {
  const res = await response;
  const data = await res.json();
  expect(res.status).toBe(status);
  if (code) expect(data).toMatchObject({ code });
  return data as Record<string, any>;
}

export const request = (group = 1555, name = 'Clan Europe!', ip = 'owner') =>
  portal('/requests', 'POST', { name, womUrl: 'https://wiseoldman.net/groups/' + group }, '', ip);
export const login = (ownerKey: string, ip = 'owner') => portal('/login', 'POST', { ownerKey }, '', ip);

export async function register(group = 1555, name = 'Clan Europe!') {
  const { requestId, ownerKey } = await json(request(group, name), 201);
  const res = await login(ownerKey);
  expect(res.status).toBe(200);
  const cookie = res.headers.get('set-cookie')!.split(';')[0];
  const call = (path: string, method = 'GET', body?: unknown) => portal(path, method, body, cookie);
  const approve = async () => (await json(admin('/requests/' + requestId + '/approve'))).clan;
  return { requestId, ownerKey, cookie, call, approve };
}
