import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PbTrackerApp } from '../src/components/PbTrackerApp';
import { api } from '../src/lib/api';

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

const updatedAt = '2026-07-26T00:00:00.000Z';
let failPageTwo: boolean;

function mockFetch(url: string) {
  if (url.includes('/api/players/by-id/2')) {
    return jsonResponse({
      id: 2,
      displayName: 'Zed',
      updatedAt,
      pbs: [{ boss: 'chambers of xeric - fastest overall (3 players)', timeSeconds: 900, rank: 4, updatedAt }],
    });
  }
  if (url.includes('/api/players/')) {
    return jsonResponse({
      ambiguous: true,
      matches: [{ id: 1, displayName: 'Zed', updatedAt }, { id: 2, displayName: 'Zed', updatedAt }],
    });
  }
  if (url.includes('/api/bosses')) return jsonResponse(['zulrah']);
  if (url.includes('/api/stats')) return jsonResponse({ trackedPlayers: 1, personalBestRecords: 1 });
  if (url.includes('/api/leaderboard/')) {
    const offset = Number(new URL(url, 'http://x').searchParams.get('offset'));
    if (offset > 0 && failPageTwo) return jsonResponse({ error: 'boom' }, 500);
    return jsonResponse({
      rows: [{ displayName: `Player at ${offset}`, timeSeconds: 60, updatedAt }],
      total: 60,
      limit: 25,
      offset,
    });
  }
  return jsonResponse([]);
}

describe('audit 2026-12-27 frontend fixes', () => {
  beforeEach(() => {
    failPageTwo = true;
    api.resetForTesting();
    vi.stubGlobal('scrollTo', vi.fn());
    Element.prototype.scrollIntoView = vi.fn();
    vi.stubGlobal('fetch', vi.fn().mockImplementation((url: string) => Promise.resolve(mockFetch(url))));
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('lets the visitor pick a player when a name is ambiguous (finding 1)', async () => {
    window.history.pushState({}, '', '/player/Zed');
    render(<PbTrackerApp />);
    const matches = await screen.findAllByRole('button', { name: /last synced/ });
    expect(matches).toHaveLength(2);
    fireEvent.click(matches[1]);
    expect(await screen.findByRole('heading', { name: 'Zed' })).toBeInTheDocument();
  });

  it('does not navigate when a key is pressed on the raid variant caret (finding 5)', async () => {
    window.history.pushState({}, '', '/player/Zed');
    render(<PbTrackerApp />);
    fireEvent.click((await screen.findAllByRole('button', { name: /last synced/ }))[1]);
    const caret = await screen.findByRole('button', { name: /Show all/ });
    fireEvent.keyDown(caret, { key: 'Enter' });
    fireEvent.keyDown(caret, { key: ' ' });
    expect(window.location.pathname).toBe('/player/Zed');
  });

  it('retries a failed leaderboard page in place (finding 12)', async () => {
    window.history.pushState({}, '', '/boss/zulrah');
    render(<PbTrackerApp />);
    fireEvent.click((await screen.findAllByRole('button', { name: 'Next' }))[0]);
    await screen.findByText('Leaderboard unavailable.');
    failPageTwo = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Player at 25')).toBeInTheDocument();
  });

  it('opens the boss when Enter beats the suggestions (finding 13)', async () => {
    window.history.pushState({}, '', '/');
    render(<PbTrackerApp />);
    const input = screen.getByRole('textbox', { name: 'Search players or bosses' });
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('/api/bosses'))).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 0));
    fireEvent.change(input, { target: { value: ' Zulrah ' } });
    fireEvent.submit(input.closest('form')!);
    expect(window.location.pathname).toBe('/boss/zulrah');
  });
});
