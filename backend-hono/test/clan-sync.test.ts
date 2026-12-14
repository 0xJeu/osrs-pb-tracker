import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runClanCommand } from '../scripts/clan-admin.js';
import { db } from '../src/db/client.js';
import { clanCodes, clanEvents, clanMemberships, clans, personalBests, playerInstallCredentials } from '../src/db/schema.js';
import * as delivery from '../src/lib/clanDelivery.js';
import * as consent from '../src/lib/clanSync.js';
import { clanRequest, createClan, syncClan } from './clanFixtures.js';

beforeEach(() => {
  vi.spyOn(delivery, 'scheduleClanDrain').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); });

async function share(code: unknown, overrides: Record<string, unknown> = {}) {
  const response = await syncClan(code, overrides);
  expect(response.status).toBe(200);
  return response.json();
}

const events = () => db.select().from(clanEvents).orderBy(clanEvents.seq);
const memberships = () => db.select().from(clanMemberships).orderBy(clanMemberships.id);
const rotate = (slug: string) => runClanCommand(['rotate-code', '--slug', slug], new Date());

it('snapshots on join, reports only faster or inserted times and renames, then leaves', async () => {
  const a = await createClan('alpha');
  const result = await share(' ' + a.code.toLowerCase().replace('-', ' ') + ' ', {
    pbs: { vorkath: 80, zulrah: 74 },
  });
  const player = { id: result.playerId, displayName: 'Test Clan' };
  expect(result.clan).toEqual({ status: 'member', code: a.code, clan: { slug: 'alpha', name: 'alpha' } });
  expect(await memberships()).toMatchObject([{ playerId: player.id, status: 'active', clanId: a.id }]);
  const snapshot = async () => (await db.select().from(personalBests).orderBy(personalBests.boss))
    .map(({ boss, timeSeconds, updatedAt }) => ({ boss, timeSeconds, recordedAt: updatedAt.toISOString() }));
  const [joined] = await events();
  expect(joined.type).toBe('member.joined');
  expect(joined.data).toEqual({ player, joinedVia: 'clan_code', pbs: await snapshot() });
  await share(a.code, { pbs: { vorkath: 70, zulrah: 74 } });
  const improved = await snapshot();
  expect((await events())[1].data).toEqual({ player, pbs: [improved[0]] });
  await share(a.code, { pbs: { vorkath: 70, zulrah: 75 } });
  expect(await snapshot()).toEqual(improved);
  expect(await events()).toHaveLength(2);
  const displayName = 'New Name';
  await share(a.code, { displayName, pbs: { vorkath: 70 } });
  expect((await share('', { displayName })).clan).toEqual({ status: 'none' });
  const rows = await events();
  expect(rows.map(row => row.type)).toEqual(['member.joined', 'pb.updated', 'member.renamed', 'member.left']);
  expect(rows[2].data).toEqual({ player: { ...player, displayName }, previousDisplayName: player.displayName });
  expect(rows[3].data).toMatchObject({ reason: 'opted_out' });
  expect(await memberships()).toMatchObject([{ status: 'left', leftReason: 'opted_out' }]);
  expect(JSON.stringify(rows.map(row => row.data))).not.toMatch(/drive-clan-test|fixture-install-secret|previousTimeSeconds/);
}, 30000);

it('applies repeated explicit switches even with identical PBs and reuses the original membership', async () => {
  const a = await createClan('alpha');
  const b = await createClan('bravo');
  await share(a.code);
  expect((await share(a.code)).deduplicated).toBe(true);
  expect((await share(b.code)).clan.code).toBe(b.code);
  const [joined, ...changes] = await events();
  expect(joined).toMatchObject({ type: 'member.joined', clanId: a.id });
  // Rows from one sync have no guaranteed seq order.
  expect(changes.sort((a, b) => a.type.localeCompare(b.type))).toMatchObject([
    { type: 'member.joined', clanId: b.id },
    { type: 'member.left', clanId: a.id, data: { reason: 'switched_clan' } },
  ]);
  expect((await share(a.code)).clan.code).toBe(a.code);
  expect(await memberships()).toMatchObject([{ status: 'active' }, { status: 'left' }]);
}, 30000);

it('keeps existing consent on every failed admission while accepting improvements', async () => {
  const a = await createClan('alpha');
  const b = await createClan('bravo');
  const next = await rotate(b.slug);
  await share(a.code, { pbs: { vorkath: 100 } });
  let time = 99;
  for (const [code, status] of [
    [null, 'invalid_code'], ['A'.repeat(33), 'invalid_code'], ['bad\0', 'invalid_code'],
    ['ZZZZ-ZZZZ', 'unknown_code'], [b.code, 'code_retired'], [next, 'clan_unavailable'],
  ]) {
    if (code === next) await db.update(clans).set({ status: 'suspended' }).where(eq(clans.id, b.id));
    const pbs = { vorkath: time-- };
    const result = await share(code, { pbs });
    expect(result.updated).toBe(1);
    expect(result.clan).toEqual({ status, currentClan: { slug: 'alpha', name: 'alpha' } });
    expect((await share(code, { pbs, accountHash: 'drive-other', displayName: 'Other' })).clan)
      .toEqual({ status, currentClan: null });
  }
  expect(await memberships()).toMatchObject([{ clanId: a.id, status: 'active' }]);
  const updates = (await events()).slice(1);
  expect(updates.map(e => e.data)).toMatchObject([99, 98, 97, 96, 95, 94].map(timeSeconds =>
    ({ pbs: [{ boss: 'vorkath', timeSeconds }] })));
  expect(updates.every(e => e.clanId === a.id && e.type === 'pb.updated')).toBe(true);
}, 60000);

it('grandfathers retired codes and preserves suspended and removed decisions', async () => {
  const a = await createClan('alpha');
  const b = await createClan('bravo');
  const { playerId } = await share(a.code);
  const next = await rotate(a.slug);
  expect((await share(a.code, { pbs: { vorkath: 66 } })).clan.code).toBe(next);
  await db.update(clans).set({ status: 'suspended' }).where(eq(clans.id, a.id));
  expect((await share(next)).clan.status).toBe('clan_unavailable');
  expect(await memberships()).toMatchObject([{ status: 'active' }]);
  await db.update(clans).set({ status: 'active' }).where(eq(clans.id, a.id));
  expect((await clanRequest(a.apiKey, '/members/' + playerId, 'DELETE')).status).toBe(200);
  expect((await share(next, { pbs: { vorkath: 65 } })).clan).toEqual({ status: 'removed', currentClan: null });
  expect(await events()).toHaveLength(2);
  await share(b.code);
  expect((await share(next)).clan).toMatchObject({ status: 'removed', currentClan: { slug: b.slug } });
  expect(await memberships()).toMatchObject([{ status: 'removed' }, { status: 'active' }]);
  expect(await events()).toHaveLength(3);
}, 30000);

it('never enrolls mismatched installs, cached denials or null players', async () => {
  const a = await createClan('alpha');
  expect((await share(a.code, { pbs: {} })).playerId).toBeNull();
  expect(await share(undefined)).not.toHaveProperty('clan');
  for (let i = 0; i < 2; i++) {
    const response = await syncClan(a.code, { installSecret: 'other-install-secret' });
    expect(response.status).toBe(409);
    expect(await response.json()).not.toHaveProperty('clan');
  }
  await db.update(playerInstallCredentials).set({ status: 'revoked' });
  expect((await syncClan(a.code)).status).toBe(409);
  expect(await memberships()).toEqual([]);
  expect(await events()).toEqual([]);
}, 20000);

it('migrates only a verified legacy URL and prioritizes a nonempty code', async () => {
  const legacyClanUrl = 'https://bot.example.org/hook';
  const a = await createClan('alpha', undefined, legacyClanUrl);
  const b = await createClan('bravo');
  const result = await share('', { legacyClanUrl: 'HTTPS://BOT.example.org:443/hook///' });
  expect(result.clan.code).toBe(a.code);
  expect(await memberships()).toMatchObject([{ joinedVia: 'legacy_url' }]);
  await db.update(clans).set({ legacyUrlVerifiedAt: null }).where(eq(clans.id, a.id));
  for (const url of [legacyClanUrl, legacyClanUrl + '2', 'x'.repeat(257)]) {
    expect((await share(undefined, { legacyClanUrl: url })).clan)
      .toMatchObject({ status: 'legacy_url_unrecognized', currentClan: { slug: a.slug } });
  }
  expect((await share(b.code, { legacyClanUrl })).clan.code).toBe(b.code);
}, 30000);

it('ships dark and isolates clan write failures from successful PB commits', async () => {
  vi.stubEnv('CLAN_FORWARDING_ENABLED', 'false');
  const commit = vi.spyOn(consent, 'commitClanSync');
  expect(await share('ZZZZ-ZZZZ')).not.toHaveProperty('clan');
  expect(commit).not.toHaveBeenCalled();
  expect(await db.select().from(clans)).toEqual([]);
  expect(await db.select().from(clanCodes)).toEqual([]);
  expect(await memberships()).toEqual([]);
  expect(await events()).toEqual([]);
  vi.stubEnv('CLAN_FORWARDING_ENABLED', 'true');
  commit.mockRejectedValueOnce(new Error('private input'));
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const result = await share('', { pbs: { vorkath: 60 } });
  expect(result.updated).toBe(1);
  expect(result).not.toHaveProperty('clan');
  expect(warn).toHaveBeenCalledWith('Clan sync failed after authorized PB commit');
  expect((await share('', { pbs: { vorkath: 60 } })).clan.status).toBe('none');
}, 20000);

it('forwards old-client changes, pauses without catch-up and skips pull-only drains', async () => {
  const a = await createClan('alpha');
  await share(a.code);
  const update = (time: number) => share(undefined, { displayName: 'Older', pbs: { vorkath: time } });
  expect(await update(65)).not.toHaveProperty('clan');
  const [joined, ...changes] = await events();
  expect(joined).toMatchObject({ type: 'member.joined' });
  // Rows from one sync have no guaranteed seq order.
  expect(changes.sort((a, b) => a.type.localeCompare(b.type))).toMatchObject([
    { type: 'member.renamed', data: { previousDisplayName: 'Test Clan' } },
    { type: 'pb.updated', data: { pbs: [{ timeSeconds: 65 }] } },
  ]);
  await db.update(clans).set({ status: 'suspended' });
  await update(64);
  expect((await share(a.code, { displayName: 'Older', pbs: { vorkath: 63 } })).clan.status).toBe('clan_unavailable');
  await db.update(clans).set({ status: 'active' });
  await update(63);
  expect(await events()).toHaveLength(3);
  expect(delivery.scheduleClanDrain).not.toHaveBeenCalled();
  expect(await (await clanRequest(a.apiKey, '/members')).json())
    .toMatchObject({ members: [{ pbs: [{ timeSeconds: 63 }] }] });
}, 30000);
