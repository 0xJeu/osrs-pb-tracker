import { expect, it, vi } from 'vitest';
import { assertDatabaseTarget } from '../../src/db/targetGuard.js';

it('rejects the example test host before Neon identity lookup', async () => {
  vi.stubEnv('DATABASE_URL', 'postgresql://TEST_BRANCH_HOST/neondb');
  try {
    await expect(assertDatabaseTarget('destructive-test')).rejects
      .toThrow('backend-hono/.env.test still has placeholder values');
  } finally {
    vi.unstubAllEnvs();
  }
});
