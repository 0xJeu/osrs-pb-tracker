import { afterEach, beforeEach, vi } from 'vitest';
import { createClan as register } from '../scripts/clan-admin.js';
import { app } from '../src/app.js';

beforeEach(() => {
  vi.stubEnv('CLAN_FORWARDING_ENABLED', 'true');
  vi.stubEnv('CLAN_WEBHOOK_SIGNING_MASTER_KEY', Buffer.alloc(32, 7).toString('base64'));
  vi.stubEnv('CLAN_WEBHOOK_ALLOW_INSECURE_LOCALHOST', 'true');
  vi.stubEnv('VERCEL', undefined);
});

afterEach(() => { vi.unstubAllEnvs(); });

export function createClan(slug: string, webhookUrl?: string, legacyUrl?: string, rawActivities = false) {
  return register(slug, slug, webhookUrl, legacyUrl, new Date(), undefined, rawActivities);
}

export async function syncClan(clanCode: unknown, overrides: Record<string, unknown> = {}) {
  return app.request('/api/sync', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      accountHash: 'drive-clan-test', displayName: 'Test Clan', installSecret: 'fixture-install-secret',
      pbs: { vorkath: 68.4 }, clanCode, ...overrides,
    }),
  });
}

export async function clanRequest(apiKey: string, path: string, method = 'GET', body?: unknown) {
  return app.request('/api/clan/v1' + path, {
    method,
    headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}
