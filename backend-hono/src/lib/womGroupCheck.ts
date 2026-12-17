export type WomGroupCheck = { checkedAt: string } & (
  | { status: 'found'; name: string; clanChat: string | null; memberCount: number; verified: boolean }
  | { status: 'not_found' | 'unavailable'; name: null; clanChat: null; memberCount: null; verified: null }
);

export async function checkWomGroup(id: number): Promise<WomGroupCheck> {
  const checkedAt = new Date().toISOString();
  const empty = { checkedAt, name: null, clanChat: null, memberCount: null, verified: null };
  try {
    const response = await fetch(`https://api.wiseoldman.net/v2/groups/${id}`, {
      headers: {
        'User-Agent': 'PBTracker-Admin/1.0 (+https://www.osrspb.com; https://github.com/0xJeu/osrs-pb-tracker/issues)',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(5000),
      redirect: 'manual',
    });
    if (response.status === 404) return { ...empty, status: 'not_found' };
    if (response.status === 200) {
      const { id: groupId, name, clanChat, memberCount, verified } = await response.json();
      if (groupId === id && typeof name === 'string' && (typeof clanChat === 'string' || clanChat === null)
          && Number.isInteger(memberCount) && memberCount >= 0 && typeof verified === 'boolean') {
        return { status: 'found', checkedAt, name, clanChat, memberCount, verified };
      }
    }
  } catch {
    // Network and parsing failures are cached just like unsuccessful responses.
  }
  return { ...empty, status: 'unavailable' };
}
