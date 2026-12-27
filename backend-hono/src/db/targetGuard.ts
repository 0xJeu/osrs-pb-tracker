import { neon } from '@neondatabase/serverless';
import { resolveDatabaseUrl } from './connection.js';

export type DatabaseRole = 'destructive-test' | 'seeded-staging';

export class PlaceholderDatabaseError extends Error {
  constructor() {
    super('backend-hono/.env.test still has placeholder values. Copy the configured .env.test from the main checkout.');
  }
}

type NeonIdentityRow = {
  projectId: string | null;
  branchId: string | null;
};

/**
 * Refuses destructive tests and staging-only utilities unless both their
 * declared purpose and Neon's server-reported identity match configuration.
 * This keeps a stale or incorrectly replaced DATABASE_URL from targeting the
 * production project.
 */
export async function assertDatabaseTarget(expectedRole: DatabaseRole): Promise<void> {
  const configuredRole = process.env.PB_TRACKER_DATABASE_ROLE;
  const expectedProjectId = process.env.PB_TRACKER_EXPECTED_PROJECT_ID;
  const expectedBranchId = process.env.PB_TRACKER_EXPECTED_BRANCH_ID;
  const connectionString = process.env.DATABASE_URL;

  if (expectedRole === 'destructive-test' && connectionString &&
      URL.parse(connectionString)?.hostname.toLowerCase() === 'test_branch_host') {
    throw new PlaceholderDatabaseError();
  }

  if (configuredRole !== expectedRole) {
    throw new Error(
      `Database safety check failed: expected PB_TRACKER_DATABASE_ROLE=${expectedRole}`
    );
  }
  if (!expectedProjectId || !expectedBranchId) {
    throw new Error(
      'Database safety check failed: expected Neon project and branch IDs are required'
    );
  }
  if (!connectionString) {
    throw new Error('Database safety check failed: DATABASE_URL is required');
  }
  if (resolveDatabaseUrl() !== connectionString) {
    throw new Error(
      'Database safety check failed: the client would connect to a different database than DATABASE_URL (check DATABASE_TARGET and DATABASE_URL_PRIMARY/STANDBY)'
    );
  }

  const sql = neon(connectionString);
  const rows = (await sql`
    SELECT
      current_setting('neon.project_id', true) AS "projectId",
      current_setting('neon.branch_id', true) AS "branchId"
  `) as NeonIdentityRow[];
  const identity = rows[0];

  if (
    identity?.projectId !== expectedProjectId ||
    identity?.branchId !== expectedBranchId
  ) {
    throw new Error(
      'Database safety check failed: DATABASE_URL does not match the configured Neon target'
    );
  }

  // Pinned so that a later dotenv load or a child process cannot redirect the client.
  process.env.DATABASE_TARGET = 'primary';
  process.env.DATABASE_URL_PRIMARY = connectionString;
}
