import { useEffect, useRef, useState } from 'react';
import { formatDate } from '../lib/format';
import { portal, PortalError, type Clan, type Events, type Members } from '../lib/portalApi';
import type { Run } from './ClanPortalPage';
import { ClanCredentials, ClanWebhook } from './ClanSettings';

const tabs = ['Overview', 'Credentials', 'Webhook', 'Members', 'Events', 'Danger zone'] as const;
type Tab = typeof tabs[number];
type Props = {
  run: Run;
  busy: boolean;
  logout: () => void;
  deleted: () => void;
  clearError: () => void;
};

export function ClanDashboard({ run, busy, logout, deleted, clearError }: Props) {
  const [clan, setClan] = useState<Clan>();
  const [tab, setTab] = useState<Tab>('Overview');
  const [notice, setNotice] = useState('');
  const [members, setMembers] = useState<Members>();
  const [events, setEvents] = useState<Events>();
  const [filter, setFilter] = useState('all');
  const [removeId, setRemoveId] = useState<number>();
  const [slug, setSlug] = useState('');
  const started = useRef(false);

  async function refresh() {
    const result = await portal.clan();
    setClan(result.clan);
    return result.clan;
  }

  function act(action: () => Promise<void>) {
    setNotice('');
    run(action);
  }

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    act(async () => { await refresh(); });
  }, []);

  async function loadMembers(after?: number) {
    setRemoveId(undefined);
    const page = await portal.members(after);
    setMembers({ ...page, members: after && members ? members.members.concat(page.members) : page.members });
  }

  async function loadEvents(status: string, after?: number) {
    const page = await portal.events(status, after);
    setFilter(status);
    setEvents({ ...page, events: after && events ? events.events.concat(page.events) : page.events });
  }

  function open(next: Tab) {
    if (tab === next) return;
    setTab(next);
    clearError();
    setNotice('');
    setRemoveId(undefined);
    setSlug('');
    if (next === 'Members' && !members) act(() => loadMembers());
    if (next === 'Events' && !events) act(() => loadEvents(filter));
  }

  function redeliver(id?: string) {
    act(async () => {
      const { requeued } = await portal.redeliver(id ? { eventIds: [id] } : { allDeadLetters: true });
      setNotice(`Requeued ${requeued} event(s).`);
      await refresh();
    });
  }

  const signOut = <button className="pbt-chip" disabled={busy} onClick={logout}>Sign out</button>;
  if (!clan) return <>{busy && <p role="status">Loading...</p>}{signOut}</>;

  const active = clan.status === 'active';
  const admin = !active && clan.suspendedBy === 'admin';
  async function togglePause() {
    try {
      const result = active ? await portal.pause() : await portal.unpause();
      setClan(result.clan);
    } catch (e) {
      if (!(e instanceof PortalError && e.code === 'ADMIN_SUSPENDED')) throw e;
      const current = await refresh();
      if (current.status !== 'suspended' || current.suspendedBy !== 'admin') {
        setNotice("Your clan's status changed. Showing the current state.");
      }
    }
  }

  const settings = { clan, act, refresh, setNotice };
  return <>
    <h1>{clan.name}</h1>
    <div className="clan-row">
      <code>{clan.slug}</code>
      <span className={active ? 'clan-badge clan-active' : 'clan-badge'}>
        {active ? 'Active' : admin ? 'Paused by PB Tracker' : 'Paused'}
      </span>
      {signOut}
    </div>
    <nav className="clan-tabs" aria-label="Clan settings">
      {tabs.map(name => <button key={name} disabled={busy} aria-pressed={tab === name} onClick={() => open(name)}>{name}</button>)}
    </nav>
    {notice && <p role="status" className="recovery-success">{notice}</p>}
    <fieldset className="clan-panel" disabled={busy} aria-label={tab}>
      {tab === 'Overview' && <div className="recovery-form">
        <h2>Delivery health</h2>
        <dl className="clan-health">
          <dt>Members</dt><dd>{clan.memberCount}</dd>
          <dt>Pending events</dt><dd>{clan.pendingEvents}</dd>
          <dt>Dead letters</dt><dd>{clan.deadLetterEvents}</dd>
          <dt>Last success</dt><dd>{clan.lastSuccessAt ? formatDate(clan.lastSuccessAt) : 'never'}</dd>
          <dt>Last failure</dt><dd>{clan.lastFailureAt ? formatDate(clan.lastFailureAt) : 'never'}</dd>
          <dt>Consecutive failures</dt><dd>{clan.consecutiveFailures}</dd>
        </dl>
        {clan.retryAfter && <p role="status">Deliveries paused until {formatDate(clan.retryAfter)}</p>}
        <button onClick={() => act(async () => {
          await portal.test();
          setNotice('Test event queued. Open Events to see it delivered.');
          await refresh();
        })}>Send test webhook</button>
        {admin ? <p role="status">PB Tracker paused this clan. Contact us with the Feedback button.</p>
          : <button onClick={() => act(togglePause)}>{active ? 'Pause' : 'Unpause'}</button>}
      </div>}
      {tab === 'Credentials' && <ClanCredentials {...settings} />}
      {tab === 'Webhook' && <ClanWebhook {...settings} setClan={setClan} />}
      {tab === 'Members' && <>
        <button className="pbt-chip" onClick={() => act(() => loadMembers())}>Refresh</button>
        {members && (members.members.length === 0
          ? <p role="status">No members yet. Members will join by entering your clan code in PB Tracker Sync once its Clan code setting ships in an update.</p>
          : <div className="clan-scroll"><table>
              <thead><tr><th>Display name</th><th>Joined</th><th>Joined via</th><th>PBs</th><th>Action</th></tr></thead>
              <tbody>{members.members.map(m => <tr key={m.playerId}>
                <td>{m.displayName}</td><td>{formatDate(m.joinedAt)}</td><td>{m.joinedVia}</td><td>{m.pbs.length}</td>
                <td>{removeId === m.playerId
                  ? <button className="pbt-chip" onClick={() => act(async () => {
                      try {
                        await portal.removeMember(m.playerId);
                      } catch (e) {
                        if (e instanceof PortalError && e.code === 'MEMBER_NOT_FOUND') return loadMembers();
                        throw e;
                      }
                      setMembers({ ...members, members: members.members.filter(row => row.playerId !== m.playerId) });
                      await refresh();
                    })}>Confirm remove</button>
                  : <button className="pbt-chip" onClick={() => setRemoveId(m.playerId)}>Remove</button>}</td>
              </tr>)}</tbody>
            </table></div>)}
        {members?.nextAfter != null && <button className="pbt-chip" onClick={() => act(() => loadMembers(members.nextAfter!))}>Load more</button>}
      </>}
      {tab === 'Events' && <>
        <div className="clan-row">
          <label>Status <select value={filter} onChange={e => {
            const status = e.target.value;
            act(() => loadEvents(status));
          }}>
            {['all', 'pending', 'delivered', 'dead_letter', 'stored'].map(s => <option key={s}>{s}</option>)}
          </select></label>
          <button className="pbt-chip" onClick={() => act(() => loadEvents(filter))}>Refresh</button>
          <button className="pbt-chip" onClick={() => redeliver()}>Redeliver all dead letters</button>
        </div>
        {events && (events.events.length === 0
          ? !busy && <p role="status">{filter === 'all' ? 'No events yet.' : 'No events with this status.'}</p>
          : <div className="clan-scroll"><table>
              <thead><tr>
                <th>Sequence</th><th>Type</th><th>Timestamp</th><th>Player</th><th>Status</th>
                <th>Attempts</th><th>Last HTTP status</th><th>Last error</th><th>Action</th>
              </tr></thead>
              <tbody>{events.events.map(e => <tr key={e.id}>
                <td>{e.sequence}</td><td>{e.type}</td><td>{formatDate(e.timestamp)}</td><td>{e.data.player?.displayName}</td>
                <td>{e.delivery.status}</td><td>{e.delivery.attempts}</td>
                <td>{e.delivery.lastHttpStatus}</td><td>{e.delivery.lastError}</td>
                <td>{e.delivery.status === 'dead_letter' && <button className="pbt-chip" onClick={() => redeliver(e.id)}>Redeliver</button>}</td>
              </tr>)}</tbody>
            </table></div>)}
        {events?.nextAfter != null && <button className="pbt-chip" onClick={() => act(() => loadEvents(filter, events.nextAfter!))}>Load more</button>}
      </>}
      {tab === 'Danger zone' && <div className="recovery-form">
        <label>Type {clan.slug} to delete<input value={slug} onChange={e => setSlug(e.target.value)} /></label>
        <button disabled={slug !== clan.slug} onClick={() => act(async () => {
          await portal.deleteClan(slug);
          deleted();
        })}>Delete clan</button>
      </div>}
    </fieldset>
  </>;
}
