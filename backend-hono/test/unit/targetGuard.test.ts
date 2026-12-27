import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Fake hosts and a mocked driver only: this file must never reach a database.
const neon = vi.fn(() => async () => [{ projectId: 'fake-project', branchId: 'fake-branch' }]);
const testUrl = 'postgresql://u:p@test.fake.invalid/db';
const otherUrl = 'postgresql://u:p@prod.fake.invalid/db';

let assertDatabaseTarget: typeof import('../../src/db/targetGuard.js').assertDatabaseTarget;
let resolveDatabaseUrl: typeof import('../../src/db/connection.js').resolveDatabaseUrl;

beforeEach(async () => {
  vi.resetModules();
  vi.doMock('@neondatabase/serverless', () => ({ neon }));
  neon.mockClear();
  vi.stubEnv('DATABASE_URL', testUrl);
  vi.stubEnv('PB_TRACKER_DATABASE_ROLE', 'destructive-test');
  vi.stubEnv('PB_TRACKER_EXPECTED_PROJECT_ID', 'fake-project');
  vi.stubEnv('PB_TRACKER_EXPECTED_BRANCH_ID', 'fake-branch');
  for (const name of ['DATABASE_URL_PRIMARY', 'DATABASE_URL_STANDBY', 'DATABASE_TARGET', 'VERCEL_ENV']) {
    vi.stubEnv(name, undefined);
  }
  ({ assertDatabaseTarget } = await import('../../src/db/targetGuard.js'));
  ({ resolveDatabaseUrl } = await import('../../src/db/connection.js'));
});

afterEach(() => {
  vi.doUnmock('@neondatabase/serverless');
  vi.unstubAllEnvs();
});

it('rejects the example test host before Neon identity lookup', async () => {
  vi.stubEnv('DATABASE_URL', 'postgresql://TEST_BRANCH_HOST/neondb');
  await expect(assertDatabaseTarget('destructive-test')).rejects
    .toThrow('backend-hono/.env.test still has placeholder values');
});

describe('the verified URL is the URL the client uses', () => {
  it.each([
    ['DATABASE_URL_PRIMARY', { DATABASE_URL_PRIMARY: otherUrl }],
    ['DATABASE_URL_STANDBY', { DATABASE_TARGET: 'standby', DATABASE_URL_STANDBY: otherUrl }],
  ])('rejects a diverging %s before any connection', async (_name, env) => {
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    await expect(assertDatabaseTarget('destructive-test')).rejects
      .toThrow('would connect to a different database than DATABASE_URL');
    expect(neon).not.toHaveBeenCalled();
  });

  it('pins the verified URL so a later dotenv load or child process cannot redirect it', async () => {
    await assertDatabaseTarget('destructive-test');
    expect(neon).toHaveBeenCalledWith(testUrl);
    // dotenv without override only fills variables that are still unset.
    process.env.DATABASE_URL_PRIMARY ??= otherUrl;
    process.env.DATABASE_TARGET ??= 'standby';
    process.env.DATABASE_URL_STANDBY ??= otherUrl;
    expect(resolveDatabaseUrl()).toBe(testUrl);
  });
});
