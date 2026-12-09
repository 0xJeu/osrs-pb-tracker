import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const fake = vi.hoisted(() => ({ store: new Map<string, number[]>(), eval: vi.fn() }));
vi.mock('@upstash/redis', () => ({ Redis: class { eval = fake.eval; } }));
import { app } from '../src/app.js';
import { db } from '../src/db/client.js';
import { hashSecret } from '../src/lib/secret.js';
import { resetSharedRateLimitForTests } from '../src/lib/sharedRateLimit.js';

const secret = 's'.repeat(20);
function redisKey(key: string) {
  return `pbt:test:shared:ratelimit:v1:${createHash('sha256').update(key).digest('hex')}`;
}
function sync(ip?: string, time = 80) {
  return app.request('/api/sync', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(ip ? { 'x-forwarded-for': ip } : {}) },
    body: JSON.stringify({ accountHash: 'shared-acct', displayName: 'Shared Fixture', installSecret: secret, pbs: { Zulrah: time } }),
  });
}
beforeEach(() => {
  vi.stubEnv('SYNC_RATE_LIMIT_REDIS_ENABLED', 'true');
  vi.stubEnv('SYNC_DENIAL_CACHE_ENABLED', 'false');
  vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://test.invalid');
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'placeholder');
  vi.stubEnv('PUBLIC_READ_MODEL_NAMESPACE', 'pbt:test:shared');
  fake.store.clear(); resetSharedRateLimitForTests();
  fake.eval.mockReset().mockImplementation((_script: string, keys: string[], args: [number, number, string, number]) => {
    const [now, window, , limit] = args;
    const recent = [...(fake.store.get(keys[0]) ?? []).filter(t => t > now - window), now].slice(-(limit + 1));
    fake.store.set(keys[0], recent); return recent.length;
  });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); resetSharedRateLimitForTests(); });
describe('sync shared rate limits', () => {
  it.each([
    ['sync-ip:203.0.113.50', 120, '203.0.113.50', 'Too many sync requests from this network, slow down.'],
    [`sync:shared-acct:${hashSecret(secret)}`, 30, undefined, 'Too many sync requests for this account, slow down.'],
  ] as const)('sheds pre-filled bucket %s before Neon', async (key, limit, ip, error) => {
    fake.store.set(redisKey(key), Array.from({ length: limit }, () => Date.now()));
    const select = vi.spyOn(db, 'select');
    const response = await sync(ip);
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual({ error, syncAttemptId: null });
    expect(select).not.toHaveBeenCalled();
  });
  it('allows normal traffic through Redis', async () => {
    expect((await sync()).status).toBe(200);
    expect(fake.eval).toHaveBeenCalled();
  });
  it('accepts writes during Redis failure and enforces the memory limit', async () => {
    fake.eval.mockRejectedValue(new Error('unavailable'));
    expect((await sync()).status).toBe(200);
    // Distinct payloads bypass the successful-sync replay path.
    for (let i = 0; i < 29; i++) expect((await sync(undefined, 79 - i)).status).toBe(200);
    expect((await sync(undefined, 49)).status).toBe(429);
    expect((await sync(undefined, 48)).status).toBe(429);
  }, 120_000);
});
