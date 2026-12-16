import { readFileSync } from 'node:fs';
import { StrictMode } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ClanPortalPage } from '../src/components/ClanPortalPage';
import { ClanDocsPage } from '../src/components/ClanDocsPage';

const name = '<img src=x onerror="window.__pwned=1">Clan';
const request = { id: 7, name, womGroupId: 1234, status: 'approved' };
const clan = {
  name, slug: 'maple', status: 'active', suspendedBy: null, code: 'ABCD-EFGH', signingSecret: 'whsec_test',
  webhookUrl: null, legacyUrl: null, memberCount: 1, pendingEvents: 0, deadLetterEvents: 1, consecutiveFailures: 0,
};
const ownerKey = 'pbto_7_' + 'A'.repeat(43);
const pending = { ...request, status: 'pending' };
const unauthorized = () => Response.json({ code: 'UNAUTHORIZED' }, { status: 401 });
const failure = (status: number, code: string) => Response.json({ code }, { status });

function mount(...responses: Response[]) {
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    const response = responses.shift();
    if (!response) throw new Error(`Unexpected ${init.method} ${url}`);
    return response;
  });
  vi.stubGlobal('fetch', fetch);
  const { container } = render(<StrictMode><ClanPortalPage /></StrictMode>);
  return { fetch, container };
}

function approved(...responses: Response[]) {
  return mount(Response.json({ request, clan }), Response.json({ clan }), ...responses);
}

const button = (name: string) => screen.getByRole('button', { name });
async function click(name: string) {
  const target = await screen.findByRole('button', { name });
  await waitFor(() => expect(target).toBeEnabled());
  fireEvent.click(target);
}
function fill(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
async function submit() {
  await screen.findByLabelText('Clan name');
  fill('Clan name', 'Maple');
  fill('Wise Old Man group link', 'https://wiseoldman.net/groups/1234');
  await click('Request a clan');
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('shows the owner key once, copies it and uses it to sign in', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  const { fetch } = mount(unauthorized(), Response.json({ requestId: 7, status: 'pending', ownerKey }, { status: 201 }),
    Response.json({ request: pending }));
  await submit();
  expect(await screen.findByText(ownerKey)).toHaveProperty('tagName', 'CODE');
  expect(screen.getByText(/will not be shown again/)).toBeVisible();
  const saved = document.querySelector<HTMLInputElement>('input[autocomplete="new-password"]');
  expect(saved?.value).toBe(ownerKey);
  const username = saved?.form?.querySelector<HTMLInputElement>('input[autocomplete="username"]');
  expect(username?.value).toBe('Maple');
  for (const field of [username, saved]) {
    expect(field).toHaveAttribute('tabindex', '-1');
    expect(field?.closest('[aria-hidden="true"]')).toBeInTheDocument();
  }
  await click('Copy owner key');
  expect(writeText).toHaveBeenCalledWith(ownerKey);
  expect(fetch).toHaveBeenCalledTimes(2);
  await click('Sign in');
  expect(await screen.findByText(/Waiting for approval/)).toBeVisible();
  expect(screen.queryByText(ownerKey)).toBeNull();
  expect(saved).not.toBeInTheDocument();
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(fetch).toHaveBeenCalledWith('/api/portal/login', expect.objectContaining({ method: 'POST', body: JSON.stringify({ ownerKey }) }));
  for (const storage of [localStorage, sessionStorage]) expect(JSON.stringify(storage)).not.toContain('pbto_');
  expect(document.cookie).not.toContain('pbto_');
  Reflect.deleteProperty(navigator, 'clipboard');
});

it.each([
  [400, 'INVALID_WOM_URL', "Use your group's link, like https://wiseoldman.net/groups/1234"],
  [409, 'WOM_GROUP_TAKEN', 'This Wise Old Man group already has a clan or a pending request.'],
  [429, 'PENDING_LIMIT', 'Too many requests are waiting for review. Try again later.'],
  [429, 'RATE_LIMITED', 'Too many attempts. Wait 10 minutes and try again.'],
] as const)('explains request error %s %s', async (status, code, message) => {
  const { fetch } = mount(unauthorized(), failure(status, code));
  await submit();
  expect(await screen.findByRole('alert')).toHaveTextContent(message);
  expect(fetch).toHaveBeenCalledWith('/api/portal/requests', expect.objectContaining({ method: 'POST' }));
});

it('rejects a bad login', async () => {
  mount(unauthorized(), unauthorized());
  expect(await screen.findByLabelText('Owner key')).toHaveAttribute('autocomplete', 'current-password');
  fill('Owner key', 'wrong');
  await click('Sign in');
  expect(await screen.findByRole('alert')).toHaveTextContent("That owner key didn't work.");
});

it('hides all forms when closed', async () => {
  const { container } = mount(failure(503, 'NOT_CONFIGURED'));
  expect(await screen.findByText("The clan portal isn't open yet.")).toBeVisible();
  expect(container.querySelector('input')).toBeNull();
  expect(screen.getByRole('link')).toHaveAttribute('href', '/docs/clans');
});

function plain(container: HTMLElement) {
  expect(screen.getByText(name)).toBeVisible();
  expect(container.querySelector('img,b')).toBeNull();
  expect(Reflect.get(window, '__pwned')).toBeUndefined();
}

it('renders a pending name literally and builds the group link from the id', async () => {
  const { container } = mount(Response.json({ request: { ...pending, womUrl: 'https://example.com' }, clan: null }));
  await screen.findByText(name);
  plain(container);
  expect(screen.getByRole('link')).toHaveAttribute('href', 'https://wiseoldman.net/groups/1234');
});

it('loads members on demand, renders names literally and confirms removal', async () => {
  const { fetch, container } = approved(Response.json({
    members: [{ playerId: 61, displayName: '<b>Maple</b>', joinedAt: '2026-12-10', joinedVia: 'clan_code', pbs: [] }],
    nextAfter: null,
  }), Response.json({ ok: true }), Response.json({ clan }));
  await screen.findByText(name);
  expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/api/portal/session', '/api/portal/clan']);
  await click('Members');
  expect(await screen.findByText('<b>Maple</b>')).toBeVisible();
  plain(container);
  await click('Overview');
  await click('Members');
  await click('Remove');
  expect(fetch).toHaveBeenCalledTimes(3);
  await click('Confirm remove');
  await screen.findByText(/No members yet/);
  expect(fetch).toHaveBeenCalledWith('/api/portal/clan/members/61', expect.objectContaining({ method: 'DELETE' }));
});

const admin = { ...clan, status: 'suspended', suspendedBy: 'admin' };
const adminNotice = /PB Tracker paused this clan/;
it('hides both actions during an admin suspension', async () => {
  mount(Response.json({ request, clan }), Response.json({ clan: admin }));
  await screen.findByText(adminNotice);
  expect(screen.queryByRole('button', { name: /^(Unpause|Pause)$/ })).toBeNull();
});

it.each([admin, clan])('refetches on unpause conflict and shows $status', async current => {
  const { fetch } = mount(Response.json({ request, clan }), Response.json({ clan: { ...admin, suspendedBy: 'owner' } }),
    failure(409, 'ADMIN_SUSPENDED'), Response.json({ clan: current }));
  await screen.findByText('Unpause');
  expect(screen.queryByRole('button', { name: 'Pause' })).toBeNull();
  await click('Unpause');
  await screen.findByText(current === admin ? adminNotice : "Your clan's status changed. Showing the current state.");
  expect(fetch).toHaveBeenCalledWith('/api/portal/clan/unpause', expect.objectContaining({ method: 'POST' }));
  expect(fetch).toHaveBeenLastCalledWith('/api/portal/clan', expect.objectContaining({ method: 'GET' }));
  expect(screen.queryByText(/ADMIN_SUSPENDED/)).toBeNull();
  if (current === clan) expect(button('Pause')).toBeVisible();
});

it('hides secrets and requires confirmation before generating a one-time key', async () => {
  const { fetch } = approved(Response.json({ apiKey: 'pbtk_test' }), Response.json({ clan }));
  await click('Credentials');
  expect(screen.queryByText(clan.signingSecret)).toBeNull();
  await click('Show');
  expect(screen.getByText(clan.signingSecret)).toBeVisible();
  await click('Generate new API key');
  expect(fetch).toHaveBeenCalledTimes(2);
  await click('Confirm rotate API key');
  await screen.findByText('pbtk_test');
  expect(fetch).toHaveBeenCalledWith('/api/portal/clan/rotate-api-key', expect.objectContaining({ method: 'POST' }));
  expect(screen.getByText(/Any previous key stopped working/)).toBeVisible();
  await click('Overview');
  await click('Credentials');
  expect(screen.queryByText('pbtk_test')).toBeNull();
});

it('saves the URL and explains challenge failures', async () => {
  const webhookUrl = 'https://bot.example.com/pb';
  const { fetch } = approved(Response.json({ clan: { ...clan, webhookUrl } }),
    Response.json({ challenge: 'token', wellKnownUrl: 'https://bot.example.com/.well-known/pb-tracker-clan-challenge.txt' }),
    Response.json({ clan: { ...clan, legacyUrl: webhookUrl, legacyChallengePending: true } }),
    Response.json({ code: 'CHALLENGE_NOT_FOUND', observedStatus: 404 }, { status: 422 }));
  await click('Webhook');
  fill('Webhook URL', webhookUrl);
  await click('Save');
  await screen.findByText('Webhook saved.');
  expect(fetch).toHaveBeenCalledWith('/api/portal/clan', expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ webhookUrl }) }));
  fill('Legacy URL', webhookUrl);
  await click('Claim');
  await screen.findByText('token');
  await click('Verify');
  expect(await screen.findByRole('alert')).toHaveTextContent('HTTP 404');
  expect(fetch).toHaveBeenLastCalledWith('/api/portal/clan/legacy-url/verify', expect.objectContaining({ method: 'POST' }));
});

it('explains disabled forwarding', async () => {
  approved(failure(409, 'FORWARDING_DISABLED'));
  await click('Send test webhook');
  expect(await screen.findByRole('alert')).toHaveTextContent("Clan sharing isn't switched on yet. Tests and redelivery will work once it is.");
});

it('requires an exact slug before deletion', async () => {
  const { fetch } = approved(Response.json({ ok: true }));
  await click('Danger zone');
  expect(button('Delete clan')).toBeDisabled();
  fill('Type maple to delete', 'Maple');
  expect(button('Delete clan')).toBeDisabled();
  fill('Type maple to delete', 'maple');
  await click('Delete clan');
  await screen.findByText(/This clan was deleted/);
  expect(fetch).toHaveBeenLastCalledWith('/api/portal/clan', expect.objectContaining({ method: 'DELETE', body: '{"confirmSlug":"maple"}' }));
});

it('loads events only when opened and requeues dead letters', async () => {
  const { fetch } = approved(Response.json({ events: [], nextAfter: null }),
    Response.json({ requeued: 0 }), Response.json({ clan }));
  await screen.findByText(name);
  expect(fetch).toHaveBeenCalledTimes(2);
  await click('Events');
  expect(await screen.findByText('No events yet.')).toHaveAttribute('role', 'status');
  expect(screen.queryByRole('table')).toBeNull();
  await click('Redeliver all dead letters');
  await screen.findByText('Requeued 0 event(s).');
  expect(fetch.mock.calls[2][0]).toMatch(/^\/api\/portal\/clan\/events\?/);
  expect(fetch).toHaveBeenCalledWith('/api/portal/clan/events/redeliver',
    expect.objectContaining({ method: 'POST', body: '{"allDeadLetters":true}' }));
});

it('discards dashboard state on expiry', async () => {
  approved(unauthorized());
  await click('Pause');
  expect(await screen.findByRole('alert')).toHaveTextContent('Your session ended. Sign in again.');
  expect(screen.getByLabelText('Owner key')).toBeVisible();
  expect(screen.queryByText(name)).toBeNull();
});

it('renders the exact receiver verification example', () => {
  const source = readFileSync('../backend-hono/scripts/fake-clan-receiver.ts', 'utf8').split('\n').slice(0, 23).join('\n');
  const { container } = render(<ClanDocsPage page="webhooks" />);
  const block = Array.from(container.querySelectorAll('pre')).find(pre => pre.textContent?.includes('verifyPbTrackerWebhook'));
  expect(block?.textContent).toBe(source);
});

it('reloads the session after a missing clan and signs out from the deleted view', async () => {
  const { fetch } = approved(failure(404, 'CLAN_NOT_FOUND'),
    Response.json({ request: { ...request, status: 'deleted' }, clan: null }), Response.json({ ok: true }));
  await click('Pause');
  await screen.findByText(/This clan was deleted/);
  expect(fetch).toHaveBeenLastCalledWith('/api/portal/session', expect.objectContaining({ method: 'GET' }));
  await click('Sign out');
  await screen.findByLabelText('Owner key');
  expect(fetch).toHaveBeenLastCalledWith('/api/portal/logout', expect.objectContaining({ method: 'POST' }));
});

it('replaces the table when no events match the selected status', async () => {
  approved(Response.json({ events: [], nextAfter: null }), Response.json({ events: [], nextAfter: null }));
  await click('Events');
  await screen.findByText('No events yet.');
  fill('Status', 'dead_letter');
  expect(await screen.findByText('No events with this status.')).toHaveAttribute('role', 'status');
  expect(screen.queryByRole('table')).toBeNull();
});

it('filters and pages events, then redelivers only the selected event', async () => {
  const event = {
    id: '123', sequence: 2, type: 'pb.updated', timestamp: '2026-12-10', data: { player: { displayName: 'Maple' } },
    delivery: { status: 'dead_letter', attempts: 8, lastHttpStatus: 500, lastError: '<b>failed</b>' },
  };
  const { fetch } = approved(Response.json({ events: [], nextAfter: null }),
    Response.json({ events: [event], nextAfter: 2 }), Response.json({ events: [], nextAfter: null }),
    Response.json({ requeued: 1 }), Response.json({ clan }));
  await click('Events');
  const select = screen.getByLabelText('Status');
  await waitFor(() => expect(select).toBeEnabled());
  fireEvent.change(select, { target: { value: 'dead_letter' } });
  await screen.findByText('<b>failed</b>');
  await click('Load more');
  await waitFor(() => expect(screen.queryByText('Load more')).toBeNull());
  expect(fetch.mock.calls[4][0]).toBe('/api/portal/clan/events?status=dead_letter&after=2');
  await click('Redeliver');
  await screen.findByText('Requeued 1 event(s).');
  expect(fetch).toHaveBeenCalledWith('/api/portal/clan/events/redeliver',
    expect.objectContaining({ body: '{"eventIds":["123"]}' }));
});

it('announces a secret copy failure without pointing to the address bar', async () => {
  vi.stubGlobal('navigator', { clipboard: undefined });
  approved();
  await click('Credentials');
  await click('Copy code');
  expect(await screen.findByText('Copy failed - select the text and copy it')).toHaveAttribute('aria-live', 'polite');
});
