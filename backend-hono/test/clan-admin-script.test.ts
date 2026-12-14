import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createClan, guardClanTarget, runClanCommand } from '../scripts/clan-admin.js';
import { app } from '../src/app.js';
import { db } from '../src/db/client.js';
import { clanCodes, clanEvents, clanMemberships, clans, players } from '../src/db/schema.js';
import { normalizeCode } from '../src/lib/clanCode.js';
import { drainClans } from '../src/lib/clanDelivery.js';
import { signingSecret } from '../src/lib/clanTransport.js';
import { hashSecret } from '../src/lib/secret.js';
import { insertTestPlayerWithPb } from './helpers.js';

const now = new Date('2026-01-01T00:00:00Z');
const command = (...args: string[]) => runClanCommand(args, now);
const create = ['create', '--slug', 'one', '--name', 'One'];
const me = (key: string) => app.request('/api/clan/v1/me', { headers: { authorization: 'Bearer ' + key } });

beforeEach(() => {
  vi.stubEnv('CLAN_WEBHOOK_SIGNING_MASTER_KEY', Buffer.alloc(32, 4).toString('base64'));
  vi.stubEnv('CLAN_FORWARDING_ENABLED', 'true');
});
afterEach(() => { vi.unstubAllEnvs(); });

it('prints exactly the three exports, verifies legacy URL and stores only a hash', async () => {
  const output = await command(...create, '--shell', '--legacy-url', 'https://BOT.example.com/pb/');
  expect(output).toMatch(/^export CLAN_CODE=[A-Z0-9]{4}-[A-Z0-9]{4}\nexport CLAN_API_KEY=pbtk_\d+_[\w-]{43}\nexport CLAN_SIGNING_SECRET=whsec_\S+$/);
  const [code, key, secret] = output.split('\n').map(line => line.slice(line.indexOf('=') + 1));
  const [clan] = await db.select().from(clans);
  expect(clan).toMatchObject({
    apiKeyHash: hashSecret(key), legacyUrl: 'https://bot.example.com/pb', legacyUrlVerifiedAt: now,
  });
  expect(secret).toBe(signingSecret(clan.id, 1));
  expect(await db.select().from(clanCodes)).toMatchObject([{ code: normalizeCode(code), status: 'active' }]);
  expect(await command('list')).not.toContain(clan.apiKeyHash);
});

it('refuses invalid targets, URLs and missing or short master keys', async () => {
  for (const role of ['production', 'test', '']) await expect(guardClanTarget(role)).rejects.toThrow();
  await expect(command(...create, '--webhook-url', 'https://127.0.0.1')).rejects.toThrow();
  await expect(command(...create, '--legacy-url', 'broken')).rejects.toThrow();
  for (const key of [undefined, 'c2hvcnQ=']) {
    vi.stubEnv('CLAN_WEBHOOK_SIGNING_MASTER_KEY', key);
    await expect(command(...create)).rejects.toThrow();
  }
  expect(await db.select().from(clans)).toHaveLength(0);
});

it('rotates credentials immediately, retires codes and changes the endpoint', async () => {
  const { apiKey, code } = JSON.parse(await command(...create));
  expect((await me(apiKey)).status).toBe(200);
  const key = await command('rotate-api-key', '--slug', 'one');
  expect((await me(apiKey)).status).toBe(401);
  expect((await me(key)).status).toBe(200);
  const next = await command('rotate-code', '--slug', 'one');
  const codes = await db.select().from(clanCodes);
  expect(codes.find(row => row.status === 'retired')?.code).toBe(normalizeCode(code));
  expect(codes.find(row => row.status === 'active')?.code).toBe(normalizeCode(next));
  const url = 'https://bot.example.com/hook';
  await command('set-webhook', '--slug', 'one', '--url', url);
  expect((await db.select().from(clans))[0].webhookUrl).toBe(url);
  await command('set-webhook', '--slug', 'one', '--none');
  expect((await db.select().from(clans))[0].webhookUrl).toBeNull();
}, 15000);

it('ages only outstanding deliveries and the selected breaker, enabling expiry', async () => {
  const a = await createClan('one', 'One', undefined, undefined, now);
  const b = await createClan('two', 'Two', undefined, undefined, now);
  await db.update(clans).set({ retryAfter: now });
  await db.insert(clanEvents).values(['pending', 'in_flight', 'delivered', 'pending'].map((status, i) => ({
    id: randomUUID(), clanId: i === 3 ? b.id : a.id, type: 'webhook.test', data: {}, status,
    occurredAt: now, nextAttemptAt: now, lastAttemptAt: now, lockedUntil: now,
  })));
  expect(JSON.parse(await command('age-events', '--slug', 'one', '--hours', '73'))).toEqual({ events: 2 });
  const aged = new Date(now.getTime() - 73 * 3600000);
  const rows = await db.select().from(clanEvents).orderBy(clanEvents.seq);
  rows.forEach((row, i) => {
    const time = i < 2 ? aged : now;
    expect(row).toMatchObject({ occurredAt: time, nextAttemptAt: time, lastAttemptAt: time, lockedUntil: time });
  });
  expect((await db.select().from(clans).orderBy(clans.id)).map(row => row.retryAfter)).toEqual([aged, now]);
  expect((await drainClans(now)).expired).toBe(2);
  expect((await db.select().from(clanEvents).orderBy(clanEvents.seq)).slice(0, 2)).toMatchObject([
    { status: 'dead_letter', lastError: 'expired' }, { status: 'dead_letter', lastError: 'expired' },
  ]);
}, 15000);

it('requires confirmation and resets clan rows and only drive- players', async () => {
  const { id } = JSON.parse(await command(...create));
  const player = await insertTestPlayerWithPb({ boss: 'vorkath', timeSeconds: 62, accountHash: 'drive-one' });
  await insertTestPlayerWithPb({ boss: 'vorkath', timeSeconds: 64, accountHash: 'keep' });
  await db.insert(clanMemberships).values({
    clanId: id, playerId: player.id, joinedAt: now, joinedVia: 'clan_code', status: 'active',
  });
  await db.insert(clanEvents).values({
    clanId: id, id: randomUUID(), type: 'webhook.test', data: {}, status: 'stored', occurredAt: now,
  });
  await expect(command('reset')).rejects.toThrow();
  expect(JSON.parse(await command('reset', '--confirm'))).toEqual({
    clans: 1, events: 1, codes: 1, memberships: 1, players: 1,
  });
  for (const table of [clans, clanMemberships, clanCodes, clanEvents]) {
    expect(await db.select().from(table)).toHaveLength(0);
  }
  expect((await db.select().from(players)).map(row => row.accountHash)).toEqual(['keep']);
}, 15000);
