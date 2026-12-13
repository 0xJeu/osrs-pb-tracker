import { createHash, randomUUID } from 'node:crypto';
import { Redis } from '@upstash/redis';
import { getPublicReadModelConfig } from './public-read-model/config.js';
import { isRateLimited, RATE_LIMIT_MAX_REQUESTS, RATE_LIMIT_WINDOW_MS } from './secret.js';

const script = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', tonumber(ARGV[1]) - tonumber(ARGV[2]))
redis.call('ZADD', KEYS[1], ARGV[1], ARGV[3])
redis.call('ZREMRANGEBYRANK', KEYS[1], 0, -(tonumber(ARGV[4]) + 2))
redis.call('PEXPIRE', KEYS[1], ARGV[2])
return redis.call('ZCARD', KEYS[1])`;

// Failure buckets are checked before auth but charged only on a denial.
const checkScript = `
return redis.call('ZCOUNT', KEYS[1], '(' .. (tonumber(ARGV[1]) - tonumber(ARGV[2])), '+inf')`;

let client: Redis | null | undefined;
let fallbackCount = 0;
let active = false;
function redis() {
  if (client !== undefined) return client;
  const config = getPublicReadModelConfig();
  client = config.redisUrl && config.redisToken
    ? new Redis({ url: config.redisUrl, token: config.redisToken, automaticDeserialization: false,
      retry: { retries: 0 }, signal: () => AbortSignal.timeout(config.timeoutMs) })
    : null;
  return client;
}
async function bounded<T>(work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('shared rate limit timeout')), getPublicReadModelConfig().timeoutMs);
    })]);
  } finally { if (timer) clearTimeout(timer); }
}
function fallback() {
  fallbackCount++;
  if (process.env.VERCEL && (fallbackCount === 1 || fallbackCount % 100 === 0)) {
    console.warn('Shared rate limit unavailable; using in-memory limiter', { fallbackCount });
  }
}

export async function isSharedRateLimited(key: string, nowMs: number = Date.now(), limit = RATE_LIMIT_MAX_REQUESTS,
  mode: 'record' | 'check' = 'record'): Promise<boolean> {
  if (process.env.SYNC_RATE_LIMIT_REDIS_ENABLED !== 'true') return isRateLimited(key, nowMs, limit, mode);
  try {
    const store = redis();
    if (!store) return isRateLimited(key, nowMs, limit, mode);
    const redisKey = `${getPublicReadModelConfig().namespace}:ratelimit:v1:${createHash('sha256').update(key).digest('hex')}`;
    const raw = await bounded(store.eval(mode === 'check' ? checkScript : script, [redisKey], [nowMs, RATE_LIMIT_WINDOW_MS, `${nowMs}:${randomUUID()}`, limit]));
    const count = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+$/.test(raw) ? Number(raw) : NaN;
    if (!Number.isFinite(count) || !Number.isInteger(count) || count < 0) throw new Error('invalid shared rate limit count');
    if (!active) {
      console.info('Shared rate limit active');
      active = true;
    }
    return mode === 'check' ? count >= limit : count > limit;
  } catch {
    fallback();
    return isRateLimited(key, nowMs, limit, mode);
  }
}

export function resetSharedRateLimitForTests() {
  client = undefined; fallbackCount = 0; active = false;
}
