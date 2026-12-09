import { createHash, randomUUID } from 'node:crypto';
import { Redis } from '@upstash/redis';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

describe.skipIf(process.env.SYNC_RATE_LIMIT_LIVE_TEST !== 'true')('live Redis shared rate limits', () => {
  let redis: Redis | undefined;
  const keys: string[] = [];
  beforeAll(() => {
    const url = process.env.SYNC_RATE_LIMIT_TEST_REDIS_URL;
    const token = process.env.SYNC_RATE_LIMIT_TEST_REDIS_TOKEN;
    if (!url || !token || !process.env.PUBLIC_READ_MODEL_NAMESPACE?.startsWith('ratelimit-test:')) {
      throw new Error('Explicit test Redis credentials and ratelimit-test: namespace required');
    }
    vi.stubEnv('UPSTASH_REDIS_REST_URL', url);
    vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', token);
    vi.stubEnv('SYNC_RATE_LIMIT_REDIS_ENABLED', 'true');
    vi.stubEnv('VERCEL', '1');
    redis = new Redis({ url, token, retry: { retries: 0 } });
  });
  afterAll(async () => {
    try {
      if (redis && keys.length) {
        await redis.del(...keys);
        for (const key of keys) expect(await redis.exists(key)).toBe(0);
      }
    } finally { vi.unstubAllEnvs(); vi.restoreAllMocks(); }
  });
  it('shares the real Lua count across instances and parses the real reply', async () => {
    const warn = vi.spyOn(console, 'warn');
    const info = vi.spyOn(console, 'info');
    const bucket = randomUUID();
    const fresh = randomUUID();
    for (const key of [bucket, fresh]) {
      const redisKey = `${process.env.PUBLIC_READ_MODEL_NAMESPACE}:ratelimit:v1:${createHash('sha256').update(key).digest('hex')}`;
      expect(redisKey.startsWith('ratelimit-test:')).toBe(true);
      keys.push(redisKey);
    }
    vi.resetModules();
    const a = await import('../src/lib/sharedRateLimit.js');
    const now = Date.now();
    for (let i = 0; i < 30; i++) expect(await a.isSharedRateLimited(bucket, now)).toBe(false);
    vi.resetModules();
    const b = await import('../src/lib/sharedRateLimit.js');
    expect(await b.isSharedRateLimited(bucket, now)).toBe(true);
    expect(await b.isSharedRateLimited(fresh, now)).toBe(false);
    expect(warn).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith('Shared rate limit active');
    expect(info).toHaveBeenCalledTimes(2);
  });
});
