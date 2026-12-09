import { describe, expect, it } from 'vitest';
import { hashSecret, isRateLimited, resetRateLimiter, rateLimiterKeyCount } from '../src/lib/secret.js';

describe('hashSecret', () => {
  it('produces a stable sha256 hex digest', () => {
    expect(hashSecret('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    );
  });

  it('produces different hashes for different inputs', () => {
    expect(hashSecret('abc')).not.toBe(hashSecret('abd'));
  });
});

describe('isRateLimited', () => {
  it('allows requests under the limit', () => {
    resetRateLimiter();
    for (let i = 0; i < 30; i += 1) {
      expect(isRateLimited('key-a')).toBe(false);
    }
  });

  it('blocks the 31st request within the window', () => {
    resetRateLimiter();
    for (let i = 0; i < 30; i += 1) {
      isRateLimited('key-b');
    }
    expect(isRateLimited('key-b')).toBe(true);
  });

  it('resets after the window passes', () => {
    resetRateLimiter();
    const start = 1_000_000;
    for (let i = 0; i < 30; i += 1) {
      isRateLimited('key-c', start);
    }
    expect(isRateLimited('key-c', start + 11 * 60 * 1000)).toBe(false);
  });

  it('tracks separate keys independently', () => {
    resetRateLimiter();
    for (let i = 0; i < 30; i += 1) {
      isRateLimited('key-d');
    }
    expect(isRateLimited('key-e')).toBe(false);
  });
});

describe('bounded limiter memory', () => {
  it('caps distinct keys at 10,000', () => {
    resetRateLimiter();
    for (let i = 0; i < 10_500; i += 1) isRateLimited(`bounded-${i}`, 1_000_000);
    expect(rateLimiterKeyCount()).toBeLessThanOrEqual(10_000);
  });

  it('prunes expired keys before evicting live keys', () => {
    resetRateLimiter();
    for (let i = 0; i < 10_000; i += 1) isRateLimited(`expired-${i}`, 1_000_000);
    isRateLimited('new-key', 1_000_000 + 11 * 60 * 1000);
    expect(rateLimiterKeyCount()).toBe(1);
  });

  it('allows a key whose only timestamp expired', () => {
    resetRateLimiter();
    isRateLimited('expired-only', 1_000_000);
    expect(isRateLimited('expired-only', 1_000_000 + 11 * 60 * 1000)).toBe(false);
  });

  it('allows 120 calls with a custom limit and blocks the 121st', () => {
    resetRateLimiter();
    for (let i = 0; i < 120; i += 1) expect(isRateLimited('custom', 1_000_000, 120)).toBe(false);
    expect(isRateLimited('custom', 1_000_000, 120)).toBe(true);
  });

  it('evicts the least recently used key while retaining an active bucket', () => {
    resetRateLimiter();
    const now = 1_000_000;
    for (let i = 0; i < 10_000; i += 1) isRateLimited(`lru-${i}`, now);
    for (let i = 1; i < 30; i += 1) isRateLimited('lru-0', now);
    isRateLimited('lru-new', now);
    expect(isRateLimited('lru-0', now)).toBe(true);
    for (let i = 0; i < 29; i += 1) expect(isRateLimited('lru-1', now)).toBe(false);
    expect(rateLimiterKeyCount()).toBe(10_000);
  });

});
