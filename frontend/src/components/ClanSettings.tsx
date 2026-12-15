import { useState } from 'react';
import { portal, PortalError, type Challenge, type Clan } from '../lib/portalApi';
import type { Run } from './ClanPortalPage';
import { CopyLinkButton } from './CopyLinkButton';

type Settings = {
  clan: Clan;
  act: Run;
  refresh: () => Promise<Clan>;
  setNotice: (message: string) => void;
};

function Value({ text, label }: { text: string; label: string }) {
  return <div className="clan-row">
    <code>{text}</code>
    <CopyLinkButton value={text} label={label} />
  </div>;
}

const consequences = {
  code: 'The old code stops admitting new members. Current members stay.',
  'signing secret': 'Your receiver must use the new secret right away. Signatures from the old one stop verifying.',
  'API key': 'The current key stops working immediately.',
};

export function ClanCredentials({ clan, act, refresh, setNotice }: Settings) {
  const [show, setShow] = useState(false);
  const [apiKey, setApiKey] = useState('');
  const [confirm, setConfirm] = useState<keyof typeof consequences>();

  function rotation(kind: keyof typeof consequences) {
    if (confirm !== kind) return (
      <button onClick={() => setConfirm(kind)}>{kind === 'API key' ? 'Generate new API key' : 'Rotate ' + kind}</button>
    );
    return <>
      <p>{consequences[kind]}</p>
      <button onClick={() => act(async () => {
        if (kind === 'API key') setApiKey((await portal.rotateKey()).apiKey);
        else if (kind === 'code') await portal.rotateCode();
        else {
          await portal.rotateSecret();
          setShow(false);
        }
        setConfirm(undefined);
        setNotice(`Rotated ${kind}.`);
        await refresh();
      })}>Confirm rotate {kind}</button>
    </>;
  }

  return <>
    <div className="recovery-form">
      <h2>Clan code</h2>
      <Value text={clan.code} label="Copy code" />
      {rotation('code')}
    </div>
    <div className="recovery-form">
      <h2>Signing secret</h2>
      <button aria-pressed={show} onClick={() => setShow(!show)}>{show ? 'Hide' : 'Show'}</button>
      {show && <Value text={clan.signingSecret} label="Copy signing secret" />}
      {rotation('signing secret')}
    </div>
    <div className="recovery-form">
      <h2>API key</h2>
      <p>Your API key is only shown when you generate it.</p>
      {apiKey && <>
        <Value text={apiKey} label="Copy API key" />
        <p role="status">Copy this key now. It will not be shown again. Any previous key stopped working.</p>
      </>}
      {rotation('API key')}
    </div>
  </>;
}

export function ClanWebhook({ clan, act, refresh, setNotice, setClan }: Settings & { setClan: (clan: Clan) => void }) {
  const [url, setUrl] = useState(clan.webhookUrl ?? '');
  const [legacy, setLegacy] = useState(clan.legacyUrl ?? '');
  const [claim, setClaim] = useState<Challenge>();

  function save(value: string | null) {
    act(async () => {
      const result = await portal.webhook(value);
      setClan(result.clan);
      setUrl(result.clan.webhookUrl ?? '');
      setNotice(value === null ? 'Webhook removed.' : 'Webhook saved.');
    });
  }

  async function verify() {
    try {
      await portal.verify();
    } catch (e) {
      if (!(e instanceof PortalError && e.code === 'CHALLENGE_NOT_FOUND')) throw e;
      const target = claim?.wellKnownUrl ?? new URL(clan.legacyUrl!).origin + '/.well-known/pb-tracker-clan-challenge.txt';
      const status = e.observedStatus ? `HTTP ${e.observedStatus}` : 'no response';
      throw new PortalError(e.status, e.code, `We fetched ${target} and didn't find the challenge (${status}).`);
    }
    setClaim(undefined);
    setNotice('Legacy bot URL verified.');
    await refresh();
  }

  return <>
    <form aria-label="Webhook" className="recovery-form" onSubmit={e => { e.preventDefault(); save(url); }}>
      <label>Webhook URL<input required value={url} onChange={e => setUrl(e.target.value)} /></label>
      <div className="clan-row">
        <button>Save</button>
        <button type="button" onClick={() => save(null)}>Remove</button>
      </div>
    </form>
    <div className="recovery-form" role="group" aria-label="Legacy bot URL">
      <h2>Legacy bot URL</h2>
      {clan.legacyUrl && <div className="clan-row">
        <code>{clan.legacyUrl}</code>
        <span className="clan-badge">{clan.legacyUrlVerifiedAt ? 'Verified' : 'Not verified'}</span>
      </div>}
      <label>Legacy URL<input value={legacy} onChange={e => setLegacy(e.target.value)} /></label>
      <button onClick={() => act(async () => {
        setClaim(await portal.claim(legacy));
        await refresh();
      })}>Claim</button>
      {claim && <>
        <Value text={claim.challenge} label="Copy challenge" />
        <p role="status">Serve exactly this text at {claim.wellKnownUrl}, then press Verify.</p>
      </>}
      {(claim || clan.legacyChallengePending) && <button onClick={() => act(verify)}>Verify</button>}
      {clan.legacyUrl && <button onClick={() => act(async () => {
        await portal.removeLegacy();
        setClaim(undefined);
        setLegacy('');
        setNotice('Legacy bot URL removed.');
        await refresh();
      })}>Remove</button>}
    </div>
  </>;
}
