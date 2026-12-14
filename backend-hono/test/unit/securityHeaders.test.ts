import { expect, it, vi } from 'vitest';
import { app } from '../../src/app.js';

vi.hoisted(() => {
  process.env.DATABASE_URL ??= 'postgres://u:p@127.0.0.1:1/unit';
});

const apiCsp = "default-src 'none'; frame-ancestors 'none'";

it.each([
  ['/api/does-not-exist', 'access-control-allow-origin', '*'],
  ['/api/clan/v1/does-not-exist', 'cache-control', 'no-store'],
])('protects %s without changing existing headers', async (path, key, value) => {
  const { status, headers } = await app.request(path);
  expect(status).toBe(404);
  expect(headers.get('X-Content-Type-Options')).toBe('nosniff');
  expect(headers.get('X-Frame-Options')).toBe('DENY');
  expect(headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
  expect(headers.get('Content-Security-Policy')).toBe(apiCsp);
  expect(headers.get(key)).toBe(value);
});

it('preserves the recovery page nonce and stricter privacy headers', async () => {
  const { status, headers } = await app.request('/api/admin/recovery');
  expect(status).toBe(200);
  const csp = headers.get('Content-Security-Policy');
  expect(csp).toContain("'nonce-");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).not.toContain(apiCsp);
  expect(headers.get('Referrer-Policy')).toBe('no-referrer');
  expect(headers.get('X-Frame-Options')).toBe('DENY');
  expect(headers.get('X-Content-Type-Options')).toBe('nosniff');
  expect(headers.get('Cache-Control')).toBe('no-store');
});
