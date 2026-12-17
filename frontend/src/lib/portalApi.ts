export type ClanRequest = {
  id: number;
  name: string;
  womGroupId: number;
  status: 'pending' | 'approved' | 'rejected' | 'deleted';
};

export type Clan = {
  name: string;
  slug: string;
  status: 'active' | 'suspended';
  suspendedBy: 'admin' | 'owner' | null;
  code: string;
  signingSecret: string;
  webhookUrl: string | null;
  legacyUrl: string | null;
  legacyUrlVerifiedAt: string | null;
  legacyChallengePending: boolean;
  memberCount: number;
  pendingEvents: number;
  deadLetterEvents: number;
  consecutiveFailures: number;
  retryAfter: string | null;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
};

type Member = {
  playerId: number;
  displayName: string;
  joinedAt: string;
  joinedVia: string;
  pbs: unknown[];
};
type ClanEvent = {
  id: string;
  sequence: number;
  timestamp: string;
  type: string;
  data: { player?: { displayName: string } };
  delivery: { status: string; attempts: number; lastHttpStatus: number | null; lastError: string | null };
};
export type Members = { members: Member[]; nextAfter: number | null };
export type Events = { events: ClanEvent[]; nextAfter: number | null };
export type Challenge = { challenge: string; wellKnownUrl: string };

export class PortalError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public observedStatus?: number | null,
  ) {
    super(message);
  }
}

async function call<T>(path: string, method = 'GET', body?: object): Promise<T> {
  const response = await fetch('/api/portal/' + path, {
    method,
    credentials: 'same-origin',
    headers: { 'X-PBT-Portal': '1', ...(body && { 'Content-Type': 'application/json' }) },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new PortalError(response.status, data.code, data.error, data.observedStatus);
  return data;
}

export const portal = {
  session: () => call<{ request: ClanRequest; clan: Pick<Clan, 'name' | 'slug'> | null }>('session'),
  request: (name: string, womUrl: string) => call<{ ownerKey: string }>('requests', 'POST', { name, womUrl }),
  login: (ownerKey: string) => call<{ request: ClanRequest }>('login', 'POST', { ownerKey }),
  logout: () => call('logout', 'POST'),
  clan: () => call<{ clan: Clan }>('clan'),
  webhook: (webhookUrl: string | null) => call<{ clan: Clan }>('clan', 'PATCH', { webhookUrl }),
  rotateCode: () => call<{ code: string }>('clan/rotate-code', 'POST'),
  rotateSecret: () => call<{ signingSecret: string }>('clan/rotate-signing-secret', 'POST'),
  rotateKey: () => call<{ apiKey: string }>('clan/rotate-api-key', 'POST'),
  test: () => call('clan/test', 'POST'),
  pause: () => call<{ clan: Clan }>('clan/pause', 'POST'),
  unpause: () => call<{ clan: Clan }>('clan/unpause', 'POST'),
  claim: (url: string) => call<Challenge>('clan/legacy-url', 'POST', { url }),
  verify: () => call('clan/legacy-url/verify', 'POST'),
  removeLegacy: () => call('clan/legacy-url', 'DELETE'),
  members: (after = 0) => call<Members>(`clan/members?after=${after}`),
  removeMember: (id: number) => call(`clan/members/${id}`, 'DELETE'),
  events: (status: string, after = 0) => call<Events>(`clan/events?status=${encodeURIComponent(status)}&after=${after}`),
  redeliver: (body: { eventIds: string[] } | { allDeadLetters: true }) =>
    call<{ requeued: number }>('clan/events/redeliver', 'POST', body),
  deleteClan: (confirmSlug: string) => call('clan', 'DELETE', { confirmSlug }),
};
