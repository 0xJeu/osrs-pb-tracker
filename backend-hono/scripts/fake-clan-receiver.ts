import { createHmac, timingSafeEqual } from 'node:crypto';

// Returns true when the request really came from PB Tracker and is fresh.
// rawBody must be the exact bytes received (do not re-serialize parsed JSON).
export function verifyPbTrackerWebhook(
  secret: string,                 // "whsec_..."
  headers: { id: string; timestamp: string; signature: string },
  rawBody: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): boolean {
  const ts = Number(headers.timestamp);
  if (!Number.isInteger(ts) || Math.abs(nowSeconds - ts) > 300) return false;
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const expected = createHmac('sha256', key)
    .update(`${headers.id}.${headers.timestamp}.${rawBody}`)
    .digest();
  return headers.signature.split(' ').some((entry) => {
    const [version, sig] = entry.split(',');
    if (version !== 'v1' || !sig) return false;
    const given = Buffer.from(sig, 'base64');
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}

import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values: { port, secret, fail, hang } } = parseArgs({
    options: {
      port: { type: 'string' }, secret: { type: 'string' },
      fail: { type: 'boolean' }, hang: { type: 'boolean' },
    },
  });
  if (!secret || !port || (fail && hang)) throw new Error('Expected --port N --secret SECRET [--fail | --hang]');
  createServer(async (req, res) => {
    const header = (name: string) => String(req.headers['webhook-' + name] ?? '');
    const id = header('id');
    const timestamp = header('timestamp');
    const signature = header('signature');
    let valid = false;
    try {
      let raw = '';
      req.setEncoding('utf8');
      for await (const chunk of req) raw += chunk;
      if (verifyPbTrackerWebhook(secret, { id, timestamp, signature }, raw)) {
        const event = JSON.parse(raw);
        valid = event.id === id && /^[a-z]+\.[a-z]+$/.test(event.type);
        console.log(valid ? `VALID ${event.type} ${id}` : 'INVALID envelope');
      } else {
        console.log('INVALID signature or timestamp');
      }
    } catch {
      console.log('INVALID body');
    }
    if (!hang) res.writeHead(fail ? 500 : valid ? 200 : 400).end();
  }).listen(Number(port), '127.0.0.1');
}
