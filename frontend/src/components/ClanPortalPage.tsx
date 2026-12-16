import { useEffect, useRef, useState } from 'react';
import { portal, PortalError, type ClanRequest } from '../lib/portalApi';
import { ClanDashboard } from './ClanDashboard';
import { CopyLinkButton } from './CopyLinkButton';
import { ErrorState, Loading } from './States';

const messages: Record<string, string> = {
  INVALID_NAME: 'Use 1–80 characters without control characters for the clan name.',
  INVALID_WOM_URL: "Use your group's link, like https://wiseoldman.net/groups/1234",
  WOM_GROUP_TAKEN: 'This Wise Old Man group already has a clan or a pending request.',
  PENDING_LIMIT: 'Too many requests are waiting for review. Try again later.',
  RATE_LIMITED: 'Too many attempts. Wait 10 minutes and try again.',
  NO_WEBHOOK_URL: 'Set a webhook URL first.',
  FORWARDING_DISABLED: "Clan sharing isn't switched on yet. Tests and redelivery will work once it is.",
  INVALID_WEBHOOK_URL: 'Use a public https URL on the default port, with a hostname (not an IP), not localhost, *.vercel.app or osrspb.com. Redirects are not followed.',
  INVALID_LEGACY_URL: 'Use a public HTTPS bot URL of up to 256 characters.',
  LEGACY_URL_TAKEN: "Another clan has claimed this URL. Contact PB Tracker if it's yours.",
  NO_CHALLENGE: 'Claim the legacy URL again before verifying.',
  CONFIRMATION_MISMATCH: "The slug didn't match.",
};

const statusText = {
  pending: "Waiting for approval. Keep your owner key: you'll use it to sign in once your clan is approved.",
  rejected: "This request wasn't approved.",
  deleted: 'This clan was deleted. PB Tracker can restore it for 30 days after deletion. Contact us with the Feedback button.',
};

type View = 'loading' | 'closed' | 'failed' | 'signedOut' | ClanRequest;
export type Run = (action: () => Promise<void>) => void;

export function ClanPortalPage() {
  const [view, setView] = useState<View>('loading');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const started = useRef(false);

  async function session(expired = false) {
    setView('loading');
    try {
      const { request, clan } = await portal.session();
      setView(request.status === 'approved' && !clan ? 'failed' : request);
    } catch (e) {
      if (e instanceof PortalError && e.status === 401) signOut(expired);
      else if (e instanceof PortalError && e.code === 'NOT_CONFIGURED') setView('closed');
      else setView('failed');
    }
  }

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void session();
  }, []);

  function signOut(expired = false) {
    setError(expired ? 'Your session ended. Sign in again.' : '');
    setView('signedOut');
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (e) {
      if (!(e instanceof PortalError)) setError('Something went wrong. Try again.');
      else if (e.code === 'NOT_CONFIGURED') setView('closed');
      else if (e.status === 401 && view === 'signedOut') setError("That owner key didn't work.");
      else if (e.status === 401) signOut(true);
      else if (e.code === 'CLAN_NOT_FOUND') await session(true);
      else if (e.status === 429 && e.code !== 'PENDING_LIMIT') setError(messages.RATE_LIMITED);
      else setError(messages[e.code] || e.message || 'Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  }

  const alert = error && <p role="alert" className="recovery-error">{error}</p>;
  const logout = () => run(async () => {
    await portal.logout();
    signOut();
  });

  return (
    <section className="recovery-page clan-page">
      <p className="recovery-kicker">Clan portal</p>
      {view === 'loading' && <Loading />}
      {view === 'failed' && <div role="alert"><ErrorState /></div>}
      {view === 'closed' && <>
        <h1 role="status">The clan portal isn't open yet.</h1>
        <a href="/docs/clans">Read the clan guide</a>
      </>}
      {view === 'signedOut' && <SignedOut run={run} busy={busy} signedIn={setView} error={error} />}
      {typeof view === 'object' && (view.status === 'approved'
        ? <ClanDashboard run={run} busy={busy} logout={logout} clearError={() => setError('')}
            deleted={() => setView({ ...view, status: 'deleted' })} />
        : <>
            <h1>{view.name}</h1>
            <a href={`https://wiseoldman.net/groups/${view.womGroupId}`}>Wise Old Man group</a>
            <p className="recovery-intro" role="status">{statusText[view.status]}</p>
            <button className="pbt-chip" disabled={busy} onClick={logout}>Sign out</button>
          </>
      )}
      {typeof view === 'object' && alert}
    </section>
  );
}

type SignedOutProps = {
  run: Run;
  busy: boolean;
  signedIn: (request: ClanRequest) => void;
  error: string;
};

function SignedOut({ run, busy, signedIn, error }: SignedOutProps) {
  const [requesting, setRequesting] = useState(false);
  const alert = error && <p role="alert" className="recovery-error">{error}</p>;
  const [key, setKey] = useState('');
  const [clanName, setClanName] = useState('');
  const login = (ownerKey: string) => run(async () => {
    setRequesting(false);
    signedIn((await portal.login(ownerKey)).request);
  });

  return <>
    <h1>Connect your clan</h1>
    <p className="recovery-intro">
      Receive signed PB updates from members who choose to share. <a href="/docs/clans">Read the clan guide</a>
    </p>
    {key ? (
      <form className="recovery-form" onSubmit={event => { event.preventDefault(); login(key); }}>
        <h2>Your owner key</h2>
        <code>{key}</code>
        {/* Rendered but off-screen so a password manager offers to save the key on Sign in. */}
        <div aria-hidden="true" style={{ position: 'absolute', left: '-9999px' }}>
          <input name="username" autoComplete="username" value={clanName} readOnly tabIndex={-1} />
          <input name="ownerKey" type="password" autoComplete="new-password" value={key} readOnly tabIndex={-1} />
        </div>
        <CopyLinkButton value={key} label="Copy owner key" />
        <p role="status">Save this key in your password manager or copy it now. It is the only way to sign in, and it will not be shown again. If you lose it, contact PB Tracker with the Feedback button.</p>
        <button disabled={busy}>Sign in</button>
        {alert}
      </form>
    ) : <>
      <form className="recovery-form" onSubmit={event => {
        event.preventDefault();
        setRequesting(true);
        const data = new FormData(event.currentTarget);
        setClanName(String(data.get('name')));
        run(async () => setKey((await portal.request(String(data.get('name')), String(data.get('womUrl')))).ownerKey));
      }}>
        <h2>Request a clan</h2>
        <label>Clan name<input name="name" required maxLength={80} /></label>
        <label>Wise Old Man group link<input name="womUrl" required placeholder="https://wiseoldman.net/groups/1234" /></label>
        <p className="recovery-safety">Paste your group's page on wiseoldman.net. Every request is checked by hand before approval.</p>
        <button disabled={busy}>Request a clan</button>
        {requesting && alert}
      </form>
      <form className="recovery-form" onSubmit={event => {
        event.preventDefault();
        login(String(new FormData(event.currentTarget).get('ownerKey')));
      }}>
        <h2>Sign in with your owner key</h2>
        <label>Owner key<input name="ownerKey" type="password" autoComplete="current-password" required /></label>
        <button disabled={busy}>Sign in</button>
        {!requesting && alert}
      </form>
    </>}
  </>;
}
