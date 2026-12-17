import { afterEach, expect, it, vi } from 'vitest';
import { portal } from '../src/lib/portalApi';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('uses only the current origin and portal header for every operation', async () => {
  vi.stubEnv('VITE_API_BASE_URL', 'https://osrs-pb-tracker-backend.vercel.app');
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json({}));
  vi.stubGlobal('fetch', fetch);
  await Promise.all([
    portal.request('Clan', 'url'), portal.login('key'), portal.logout(), portal.session(), portal.clan(),
    portal.webhook(null), portal.rotateCode(), portal.rotateSecret(), portal.rotateKey(), portal.test(),
    portal.pause(), portal.unpause(), portal.members(), portal.removeMember(61), portal.events('pending'),
    portal.redeliver({ allDeadLetters: true }), portal.claim('url'), portal.verify(), portal.removeLegacy(),
    portal.deleteClan('slug'),
  ]);
  expect(fetch).toHaveBeenCalledTimes(Object.keys(portal).length);
  for (const [url, init] of fetch.mock.calls) {
    expect(url).toMatch(/^\/api\/portal\//);
    expect(init.credentials).toBe('same-origin');
    const headers = new Headers(init.headers);
    expect(headers.get('X-PBT-Portal')).toBe('1');
    if (init.body) expect(headers.get('Content-Type')).toBe('application/json');
  }
});

it('retains both statuses on a failed verification without retry', async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({
    code: 'CHALLENGE_NOT_FOUND', observedStatus: 404, error: 'Missing',
  }, { status: 422 }));
  vi.stubGlobal('fetch', fetch);
  await expect(portal.verify()).rejects.toMatchObject({
    status: 422, code: 'CHALLENGE_NOT_FOUND', observedStatus: 404, message: 'Missing',
  });
  expect(fetch).toHaveBeenCalledOnce();
});
