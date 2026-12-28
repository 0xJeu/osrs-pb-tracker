import { afterEach, expect, it, vi } from 'vitest';
import { verifyPbTrackerWebhook } from '../../scripts/fake-clan-receiver.js';
import { expiryCutoff, isExpired, nextDeliveryState } from '../../src/lib/clanState.js';
import {
  blockedAddress, getChallenge, sendWebhook, signingSecret, signWebhook, validateWebhookUrl, webhookTarget,
} from '../../src/lib/clanTransport.js';

afterEach(() => { vi.unstubAllEnvs(); });

it('matches the Standard Webhooks vector and verifies freshness, raw bytes, key and version', () => {
  const secret = 'whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw';
  const id = 'msg_p5jXN8AQM9LWM0D4loKWxJek';
  const timestamp = '1614265330';
  const body = '{"test": 2432232314}';
  const signature = signWebhook(secret, id, timestamp, body);
  expect(signature).toBe('v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=');
  const check = (sig = signature, raw = body, key = secret, delta = 0) =>
    verifyPbTrackerWebhook(key, { id, timestamp, signature: sig }, raw, +timestamp + delta);
  expect(check()).toBe(true);
  expect(check(signature, body, secret, 301)).toBe(false);
  expect(check(signature, body, secret, -301)).toBe(false);
  expect(check(signature, body + ' ')).toBe(false);
  expect(check(signature, body, 'whsec_YQ==')).toBe(false);
  expect(check(signature.replace('v1', 'v2'))).toBe(false);
  expect(check('v1,YQ== ' + signature)).toBe(true);
});

it('requires a configured master key and separates secrets by clan and version', () => {
  vi.stubEnv('CLAN_WEBHOOK_SIGNING_MASTER_KEY', Buffer.alloc(31).toString('base64'));
  expect(() => signingSecret(1, 1)).toThrow();
  vi.stubEnv('CLAN_WEBHOOK_SIGNING_MASTER_KEY', Buffer.alloc(32).toString('base64'));
  expect(signingSecret(1, 1)).not.toBe(signingSecret(2, 1));
  expect(signingSecret(1, 1)).not.toBe(signingSecret(1, 2));
});

it('permits public HTTPS endpoints and refuses disallowed URLs', () => {
  const allowed = 'https://bot.example.com/hook?x=1';
  expect(validateWebhookUrl(allowed)).toBe(true);
  for (const url of [
    'http://bot.example.com', 'https://1.2.3.4/', 'https://[::1]/', 'https://localhost/',
    'https://u:p@bot.example.com', 'https://bot.example.com:8443/', 'https://x.vercel.app/',
    'https://osrspb.com/x', allowed.padEnd(513, 'x'), allowed + '#', 'https://x.local',
    'https://x.internal', 'https://x.localhost', 'https://localhost./', 'https://127.1/',
  ]) expect(validateWebhookUrl(url), url).toBe(false);
});

it('allows HTTP only for explicit loopback in local development, including at send time', async () => {
  const raw = 'http://127.0.0.1:4100/hook';
  vi.stubEnv('VERCEL', undefined);
  vi.stubEnv('CLAN_WEBHOOK_ALLOW_INSECURE_LOCALHOST', 'true');
  expect(validateWebhookUrl(raw)).toBe(true);
  expect(webhookTarget(raw)?.href).toBe(raw);
  expect(webhookTarget('http://localhost:4100/hook')?.href).toBe(raw);
  expect(webhookTarget('http://127.1:4100/hook')).toBeNull();
  for (const vercel of ['1', undefined]) {
    vi.stubEnv('VERCEL', vercel);
    vi.stubEnv('CLAN_WEBHOOK_ALLOW_INSECURE_LOCALHOST', vercel ? 'true' : 'false');
    expect(validateWebhookUrl(raw)).toBe(false);
    expect(webhookTarget(raw)).toBeNull();
    expect((await sendWebhook(raw, '', {}, 100)).error).toBe('blocked_address');
  }
});

it('rejects internal ranges and mapped addresses, including mixed DNS results', async () => {
  for (const ip of ['10.0.0.1', '100.64.0.1', '169.254.169.254', '127.0.0.1', '::1', 'fd00::1',
    '::10.0.0.5', '::ffff:ffff', '2002:0a00:0005::1', '2002:ffff::1',
    '::ffff:192.168.1.1', '64:ff9b::1', 'fe80::1', '::']) expect(blockedAddress(ip), ip).toBe(true);
  expect(blockedAddress('8.8.8.8')).toBe(false);
  expect(blockedAddress('2606:4700::1111')).toBe(false);
  const result = await sendWebhook('https://bot.example.com', '', {}, 500,
    async () => [{ address: '8.8.8.8', family: 4 }, { address: '10.0.0.5', family: 4 }]);
  expect(result.error).toBe('blocked_address');
});

it('jitter affects the event but not the breaker, which caps at a day and clears on success', () => {
  const now = new Date(0);
  const step = (attemptCount: number, jitter: number, outcome: 'success' | 'failure' = 'failure') =>
    nextDeliveryState({ now, attemptCount, consecutiveFailures: attemptCount, outcome, random: () => jitter });
  [1, 5, 30, 120, 360, 720, 1440].forEach((minutes, i) => {
    for (const random of [0, 0.5, 1]) {
      const { event, clan } = step(i, random);
      expect(event.status).toBe('pending');
      expect(event.attemptCount).toBe(i + 1);
      expect(event.nextAttemptAt).toEqual(new Date(minutes * (54000 + random * 12000)));
      expect(clan).toEqual({ consecutiveFailures: i + 1, retryAfter: new Date(minutes * 60000) });
    }
  });
  expect(step(7, 0).event).toMatchObject({ status: 'dead_letter', deadLetteredAt: now, nextAttemptAt: null });
  expect(step(7, 0).clan.retryAfter).toEqual(new Date(86400000));
  expect(step(4, 0, 'success').clan).toEqual({ consecutiveFailures: 0, retryAfter: null });
  expect(isExpired(now, new Date((72 * 60 - 1) * 60000))).toBe(false);
  expect(isExpired(now, new Date(72 * 3600000))).toBe(true);
});

it('uses an inclusive 72-hour cutoff before background claims', () => {
  const now = new Date('2026-12-13T18:04:05.123Z');
  expect(expiryCutoff(now)).toEqual(new Date('2026-12-10T18:04:05.123Z'));
  expect(isExpired(new Date(+expiryCutoff(now) + 1), now)).toBe(false);
  expect(isExpired(expiryCutoff(now), now)).toBe(true);
});

it('blocks Teredo and local-use NAT64 without blocking adjacent ranges', async () => {
  const teredo = '2001:0:4136:e378:8000:63bf:3fff:fdd2';
  for (const ip of [teredo, '2001::1', '64:ff9b:1::a00:5', '64:ff9b:1:ffff::1']) {
    expect.soft(blockedAddress(ip), ip).toBe(true);
  }
  for (const ip of ['2001:4860:4860::8888', '2001:db8::1', '64:ff9b:2::1']) {
    expect(blockedAddress(ip), ip).toBe(false);
  }
  const result = await sendWebhook('https://bot.example.com', '', {}, 500,
    async () => [{ address: teredo, family: 6 }]);
  expect(result.error).toBe('blocked_address');
});

it('checks DNS once at connect time for challenge reads', async () => {
  const lookup = vi.fn(async () => [{ address: '2001::1', family: 6 }]);
  const result = await getChallenge('https://legacy.example.com/.well-known/pb-tracker-clan-challenge.txt', 500, lookup);
  expect(result.error).toBe('blocked_address');
  expect(lookup).toHaveBeenCalledTimes(1);
});
