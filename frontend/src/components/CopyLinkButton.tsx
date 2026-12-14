import { useState } from 'react';

export function CopyLinkButton() {
  const [status, setStatus] = useState('');

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setStatus('Link copied');
    } catch {
      setStatus('Copy failed - use the address bar');
    }
  }

  return (
    <>
      <button type="button" className="pbt-chip" onClick={copyLink}>Copy link</button>
      <span aria-live="polite">{status}</span>
    </>
  );
}
