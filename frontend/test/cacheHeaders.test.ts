import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const config: {
  headers: { source: string; headers: { key: string; value: string }[] }[];
  rewrites: { source: string; destination: string; has?: { value: string }[] }[];
} = JSON.parse(readFileSync(path.resolve(__dirname, '../../vercel.json'), 'utf8'));

describe('frontend cache policy', () => {
  it.each([
    ['/assets/(.*)', '/assets/index-BYCcmWiF.js', 'public, max-age=31536000, immutable'],
    ['/banners/(.*)', '/banners/vorkath.png', 'public, max-age=86400'],
  ])('sets Cache-Control for %s', (source, url, value) => {
    const rule = config.headers.find(entry => entry.source === source);
    expect(rule?.headers).toEqual([{ key: 'Cache-Control', value }]);
    expect(url).toMatch(new RegExp('^' + source + '$'));
  });

  it('leaves HTML, SPA routes and API responses alone', () => {
    for (const { source, headers } of config.headers) {
      if (!headers.some(header => header.key.toLowerCase() === 'cache-control')) continue;
      const pattern = new RegExp('^' + source + '$');
      for (const url of ['/', '/index.html', '/player/x', '/api/stats']) {
        expect(url).not.toMatch(pattern);
      }
    }
  });

  it('keeps the API proxy first and excludes missing assets from the SPA fallback', () => {
    expect(config.rewrites).toEqual([
      {
        source: '/api/:path*',
        destination: 'https://osrs-pb-tracker-backend.vercel.app/api/:path*',
      },
      {
        source: '/player/:name',
        has: [{ type: 'header', key: 'user-agent', value: '.*(Discordbot|Twitterbot|Slackbot|facebookexternalhit|TelegramBot|WhatsApp|LinkedInBot).*' }],
        destination: 'https://osrs-pb-tracker-backend.vercel.app/api/share/player/:name',
      },
      {
        source: '/boss/:boss',
        has: [{ type: 'header', key: 'user-agent', value: '.*(Discordbot|Twitterbot|Slackbot|facebookexternalhit|TelegramBot|WhatsApp|LinkedInBot).*' }],
        destination: 'https://osrs-pb-tracker-backend.vercel.app/api/share/boss/:boss',
      },
      { source: '/((?!assets/).*)', destination: '/index.html' },
    ]);
    for (const rule of config.rewrites.slice(1, 3)) {
      const bots = new RegExp(rule.has![0].value);
      expect('Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)').toMatch(bots);
      expect('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36')
        .not.toMatch(bots);
    }
    const fallback = new RegExp('^' + config.rewrites[3].source + '$');
    expect('/assets/x.js').not.toMatch(fallback);
    expect('/').toMatch(fallback);
    expect('/boss/vorkath').toMatch(fallback);
    expect('/player/x').toMatch(fallback);
  });
});
