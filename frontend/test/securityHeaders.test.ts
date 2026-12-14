import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, it } from 'vitest';

const config = JSON.parse(readFileSync(resolve(__dirname, '../../vercel.json'), 'utf8'));

it('applies the frontend policy only outside the API proxy', () => {
  const rule = config.headers.find(({ source }: { source: string }) => source === '/((?!api/).*)');
  expect(rule).toBeDefined();
  for (const entry of config.headers) {
    if (entry === rule) continue;
    for (const { key } of entry.headers) {
      expect(key.toLowerCase(), 'A second policy could block the recovery page nonce.').toBe('cache-control');
    }
  }
  const { source, headers } = rule;
  const matcher = new RegExp('^' + source + '$');
  for (const path of ['/', '/player/x']) {
    expect(matcher.test(path), 'Direct SPA visits need the same protection as the home page.').toBe(true);
  }
  for (const path of ['/api/stats', '/api/admin/recovery']) {
    expect(matcher.test(path), 'A shared SPA policy would block the admin script and styles.').toBe(false);
  }

  const policy = Object.fromEntries(headers.map(({ key, value }: { key: string; value: string }) => [key, value]));
  expect(policy, 'HTML needs an enforcing CSP, framing and MIME protections, and limited referrers.').toEqual({
    'Content-Security-Policy': expect.any(String),
    'X-Frame-Options': 'DENY',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
  });
  const csp = policy['Content-Security-Policy'];
  expect(csp, 'The bundle needs neither inline execution nor dynamic evaluation.').not.toMatch(/'unsafe-(inline|eval)'/);
  const directives = csp.split('; ').map((part: string) => part.split(' '));
  expect(directives, 'Only the bundled same-origin module should run.').toContainEqual(['script-src', "'self'"]);
  expect(directives, 'Embedding the site would allow clickjacking.').toContainEqual(['frame-ancestors', "'none'"]);
  expect(directives, 'Production calls the backend directly, local builds use /api, and icons need Wiki lookups.').toContainEqual([
    'connect-src', "'self'", 'https://osrs-pb-tracker-backend.vercel.app', 'https://oldschool.runescape.wiki',
  ]);
  expect(directives, 'Banners load locally and resolved thumbnails load from the Wiki.').toContainEqual([
    'img-src', "'self'", 'https://oldschool.runescape.wiki',
  ]);
});

it('keeps the API proxy ahead of the SPA fallback', () => {
  expect([config.rewrites[0], config.rewrites.at(-1)], 'Putting the fallback first would serve HTML to API clients.').toEqual([
    { source: '/api/:path*', destination: 'https://osrs-pb-tracker-backend.vercel.app/api/:path*' },
    { source: '/((?!assets/).*)', destination: '/index.html' },
  ]);
});
