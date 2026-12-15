import { useEffect, useState } from 'react';

export function CopyLinkButton({ value, label = 'Copy link' }: { value?: string; label?: string }) {
  const [status, setStatus] = useState('');

  useEffect(() => setStatus(''), [value]);

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(value ?? window.location.href);
      setStatus(value === undefined ? 'Link copied' : 'Copied');
    } catch {
      setStatus(value === undefined ? 'Copy failed - use the address bar' : 'Copy failed - select the text and copy it');
    }
  }

  return (
    <>
      <button type="button" className="pbt-chip" onClick={copyLink}>{label}</button>
      <span role={value === undefined ? undefined : 'status'} aria-live="polite">{status}</span>
    </>
  );
}
