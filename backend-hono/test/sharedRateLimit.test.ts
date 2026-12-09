import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const fake = vi.hoisted(() => ({ store: new Map<string, number[]>(), eval: vi.fn(), constructor: vi.fn() }));
vi.mock('@upstash/redis', () => ({ Redis: class { constructor(options: unknown) { fake.constructor(options); } eval = fake.eval; } }));

async function instance() {
  vi.resetModules();
  return import('../src/lib/sharedRateLimit.js');
}
function count(_script: string, keys: string[], args: [number, number, string, number]) {
  const [now, window, , limit] = args;
  const recent = [...(fake.store.get(keys[0]) ?? []).filter(t => t > now - window), now].slice(-(limit + 1));
  fake.store.set(keys[0], recent);
  return recent.length;
}
beforeEach(() => {
  vi.stubEnv('SYNC_RATE_LIMIT_REDIS_ENABLED', 'true');
  vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://test.invalid');
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'placeholder');
  vi.stubEnv('PUBLIC_READ_MODEL_NAMESPACE', 'pbt:test:shared');
  vi.stubEnv('VERCEL', '1');
  fake.store.clear(); fake.eval.mockReset().mockImplementation(count); fake.constructor.mockClear();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('shared sliding-window limits', () => {
  it.each(['number', 'string'])('counts across two instances with %s replies and opaque keys', async shape => {
    fake.eval.mockImplementation((...args: Parameters<typeof count>) => {
      const result = count(...args); return shape === 'string' ? String(result) : result;
    });
    const a = await instance();
    const now = 1_000_000;
    for (let i = 0; i < 30; i++) expect(await a.isSharedRateLimited('sync:acct:hash', now)).toBe(false);
    expect(console.info).toHaveBeenCalledOnce();
    expect(console.info).toHaveBeenCalledWith('Shared rate limit active');
    const b = await instance();
    expect(await b.isSharedRateLimited('sync:acct:hash', now)).toBe(true);
    expect(console.info).toHaveBeenCalledTimes(2);
    for (let i = 0; i < 60; i++) {
      expect(await a.isSharedRateLimited('sync-ip:203.0.113.50', now, 120)).toBe(false);
      expect(await b.isSharedRateLimited('sync-ip:203.0.113.50', now, 120)).toBe(false);
    }
    expect(await b.isSharedRateLimited('sync-ip:203.0.113.50', now, 120)).toBe(true);
    expect(await a.isSharedRateLimited('sync:acct:hash', now + 600_001)).toBe(false);
    expect(console.warn).not.toHaveBeenCalled();
    const members = new Set<string>();
    for (const [, keys, args] of fake.eval.mock.calls) {
      expect(keys[0]).toMatch(/^pbt:test:shared:ratelimit:v1:[0-9a-f]{64}$/);
      expect(JSON.stringify([keys, args])).not.toMatch(/sync:acct|203\.0\.113|hash/);
      expect(args[1]).toBe(600_000);
      expect(args[2]).toMatch(/^\d+:[0-9a-f-]{36}$/);
      members.add(args[2]);
    }
    expect(members.size).toBe(fake.eval.mock.calls.length);
    expect(fake.constructor).toHaveBeenCalledTimes(2);
  });

  it.each([undefined, 'false', 'missing credentials'])('keeps per-instance memory for %s', async flag => {
    vi.stubEnv('SYNC_RATE_LIMIT_REDIS_ENABLED', flag === 'missing credentials' ? 'true' : flag);
    if (flag === 'missing credentials') {
      for (const name of ['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN', 'KV_REST_API_URL', 'KV_REST_API_TOKEN']) vi.stubEnv(name, undefined);
    }
    const a = await instance();
    for (let i = 0; i < 30; i++) expect(await a.isSharedRateLimited('sync:acct:hash', 100)).toBe(false);
    const b = await instance();
    expect(await b.isSharedRateLimited('sync:acct:hash', 100)).toBe(false);
    expect(await a.isSharedRateLimited('sync:acct:hash', 100)).toBe(true);
    expect(fake.constructor).not.toHaveBeenCalled(); expect(fake.eval).not.toHaveBeenCalled();
    expect(console.info).not.toHaveBeenCalled(); expect(console.warn).not.toHaveBeenCalled();
  });

  it('reads the flag on each call and resets the client and live log', async () => {
    const a = await instance();
    await a.isSharedRateLimited('key');
    vi.stubEnv('SYNC_RATE_LIMIT_REDIS_ENABLED', 'false');
    await a.isSharedRateLimited('key');
    expect(fake.eval).toHaveBeenCalledTimes(1);
    a.resetSharedRateLimitForTests();
    vi.stubEnv('SYNC_RATE_LIMIT_REDIS_ENABLED', 'true');
    await a.isSharedRateLimited('key');
    expect(fake.constructor).toHaveBeenCalledTimes(2);
    expect(console.info).toHaveBeenCalledTimes(2);
  });

  it('falls back for every rejected check and samples private warnings', async () => {
    fake.eval.mockRejectedValue(new Error('unavailable'));
    const a = await instance();
    for (let i = 0; i < 100; i++) expect(await a.isSharedRateLimited('sync:acct:hash', 100)).toBe(i >= 30);
    expect(console.info).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledTimes(2);
    expect(console.warn).toHaveBeenNthCalledWith(1, 'Shared rate limit unavailable; using in-memory limiter', { fallbackCount: 1 });
    expect(console.warn).toHaveBeenNthCalledWith(2, 'Shared rate limit unavailable; using in-memory limiter', { fallbackCount: 100 });
    a.resetSharedRateLimitForTests();
    await a.isSharedRateLimited('sync:acct:hash', 100);
    expect(console.warn).toHaveBeenLastCalledWith('Shared rate limit unavailable; using in-memory limiter', { fallbackCount: 1 });
  });

  it.each(['OK', null, '', '1.5', {}, -1, 1.5, Infinity, 'Infinity'])('falls back for invalid reply %j', async reply => {
    fake.eval.mockResolvedValue(reply);
    const a = await instance();
    for (let i = 0; i < 31; i++) expect(await a.isSharedRateLimited('private-key', 100)).toBe(i === 30);
    expect(console.warn).toHaveBeenCalledOnce();
    expect(console.warn).toHaveBeenCalledWith('Shared rate limit unavailable; using in-memory limiter', { fallbackCount: 1 });
    expect(console.info).not.toHaveBeenCalled();
  });

  it('bounds an eval that never settles without sleeping', async () => {
    vi.useFakeTimers(); vi.stubEnv('PUBLIC_READ_MODEL_REDIS_TIMEOUT_MS', '20');
    fake.eval.mockImplementation(() => new Promise(() => {}));
    const a = await instance();
    const result = a.isSharedRateLimited('key', 100);
    await vi.advanceTimersByTimeAsync(20);
    expect(await result).toBe(false);
    expect(console.warn).toHaveBeenCalledOnce();
  });
  it('keeps fallback warnings silent outside Vercel', async () => {
    vi.stubEnv('VERCEL', undefined); fake.eval.mockRejectedValue(new Error('offline'));
    const a = await instance(); await a.isSharedRateLimited('key');
    expect(console.warn).not.toHaveBeenCalled();
  });
});
