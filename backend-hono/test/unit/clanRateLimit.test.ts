import { afterEach, expect, it, vi } from 'vitest';
import { RATE_LIMIT_WINDOW_MS, resetRateLimiter } from '../../src/lib/secret.js';
import { isSharedRateLimited, resetSharedRateLimitForTests } from '../../src/lib/sharedRateLimit.js';

const evaluate = vi.hoisted(() => vi.fn());
vi.mock('@upstash/redis', () => ({ Redis: class { eval = evaluate; } }));

afterEach(() => {
  vi.unstubAllEnvs();
  resetRateLimiter();
  resetSharedRateLimitForTests();
  evaluate.mockReset();
});

const key = 'clan:failures:192.0.2.1';

it('checks failures before lookup without counting successful traffic', async () => {
  vi.stubEnv('SYNC_RATE_LIMIT_REDIS_ENABLED', 'false');
  for (let i = 0; i < 31; i++) expect(await isSharedRateLimited(key, 0, 30, 'check')).toBe(false);
  for (let i = 0; i < 30; i++) expect(await isSharedRateLimited(key, 0, 30)).toBe(false);
  expect(await isSharedRateLimited(key, 1, 30, 'check')).toBe(true);
  expect(await isSharedRateLimited(key, RATE_LIMIT_WINDOW_MS, 30, 'check')).toBe(false);
});

it('reads the same hashed Redis bucket that records failed attempts', async () => {
  vi.stubEnv('SYNC_RATE_LIMIT_REDIS_ENABLED', 'true');
  vi.stubEnv('UPSTASH_REDIS_REST_URL', 'https://test.invalid');
  vi.stubEnv('UPSTASH_REDIS_REST_TOKEN', 'placeholder');
  evaluate.mockResolvedValue(30);
  expect(await isSharedRateLimited(key, 100, 30)).toBe(false);
  expect(await isSharedRateLimited(key, 101, 30, 'check')).toBe(true);
  const [[record, recordKeys], [check, checkKeys]] = evaluate.mock.calls;
  expect(record).toContain('ZADD');
  expect(check).toContain('ZCOUNT');
  expect(check).not.toContain('ZADD');
  expect(checkKeys).toEqual(recordKeys);
  expect(checkKeys[0]).not.toContain(key);
});
