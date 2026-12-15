import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { CopyLinkButton } from '../src/components/CopyLinkButton';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('copies the exact highlighted URL and announces success', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  window.history.replaceState(null, '', '/boss/vorkath?highlight=Tie%20Tester%20B');
  render(<CopyLinkButton />);
  fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
  expect(writeText).toHaveBeenCalledWith(window.location.href);
  expect(await screen.findByText('Link copied')).toHaveAttribute('aria-live', 'polite');
});

it.each([undefined, { writeText: vi.fn().mockRejectedValue(new Error('denied')) }])(
  'announces clipboard failure for %o', async clipboard => {
    vi.stubGlobal('navigator', { clipboard });
    render(<CopyLinkButton />);
    fireEvent.click(screen.getByRole('button'));
    expect(await screen.findByText('Copy failed - use the address bar')).toHaveAttribute('aria-live', 'polite');
  },
);
