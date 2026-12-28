import { afterEach, expect, it, vi } from 'vitest';
import { checkWomGroup } from '../../src/lib/womGroupCheck.js';

const group = { id: 3578, name: 'Example', clanChat: 'Chat', memberCount: 20, verified: true };
const empty = { name: null, clanChat: null, memberCount: null, verified: null };

afterEach(() => { vi.restoreAllMocks(); });

async function check(reply: () => Response) {
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => reply());
  const result = await checkWomGroup(group.id);
  expect(spy).toHaveBeenCalledTimes(1);
  expect(spy).toHaveBeenCalledWith('https://api.wiseoldman.net/v2/groups/3578', expect.objectContaining({
    headers: {
      'User-Agent': 'PBTracker-Admin/1.0 (+https://www.osrspb.com; https://github.com/0xJeu/osrs-pb-tracker/issues)',
      Accept: 'application/json',
    },
    signal: expect.any(AbortSignal),
  }));
  expect(new Date(result.checkedAt).toISOString()).toBe(result.checkedAt);
  return result;
}

it.each(['Chat', null])('keeps only group review fields with clan chat %s', async clanChat => {
  const result = await check(() => Response.json({ ...group, clanChat, memberships: [{}], description: 'extra' }));
  expect(result).toStrictEqual({
    status: 'found', checkedAt: expect.any(String), name: 'Example', clanChat, memberCount: 20, verified: true,
  });
});

it('recognizes a 404 regardless of body', async () => {
  expect(await check(() => new Response('missing', { status: 404 })))
    .toStrictEqual({ ...empty, status: 'not_found', checkedAt: expect.any(String) });
});

it.each([
  ['429', () => new Response(null, { status: 429 })],
  ['500', () => new Response(null, { status: 500 })],
  ['timeout', () => { throw new DOMException('', 'TimeoutError'); }],
  ['network', () => { throw new TypeError('offline'); }],
  ['invalid JSON', () => new Response('bad')],
  ['wrong id', () => Response.json({ ...group, id: 1 })],
  ['invalid name', () => Response.json({ ...group, name: null })],
  ['invalid chat', () => Response.json({ ...group, clanChat: false })],
  ['negative count', () => Response.json({ ...group, memberCount: -1 })],
  ['fractional count', () => Response.json({ ...group, memberCount: 1.5 })],
  ['invalid flag', () => Response.json({ ...group, verified: 1 })],
] as const)('returns unavailable on %s', async (_, reply) => {
  expect(await check(reply)).toStrictEqual({ ...empty, status: 'unavailable', checkedAt: expect.any(String) });
});
