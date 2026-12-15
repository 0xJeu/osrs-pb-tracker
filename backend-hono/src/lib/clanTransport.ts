import { createHmac } from 'node:crypto';
import { lookup as resolve } from 'node:dns/promises';
import * as http from 'node:http';
import * as https from 'node:https';
import { BlockList, isIP } from 'node:net';

export function signingSecret(id: number, version: number) {
  const master = process.env.CLAN_WEBHOOK_SIGNING_MASTER_KEY ?? '';
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(master) || Buffer.from(master, 'base64').length < 32) {
    throw new Error('Expected a base64 signing master key of at least 32 bytes');
  }
  return 'whsec_' + createHmac('sha256', master)
    .update(`pbt-clan-signing:${id}:${version}`).digest('base64');
}

export function signWebhook(secret: string, id: string, timestamp: string, body: string) {
  return 'v1,' + createHmac('sha256', Buffer.from(secret.slice(6), 'base64'))
    .update(`${id}.${timestamp}.${body}`).digest('base64');
}

const blocked = new BlockList();
for (const range of [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
  '172.16.0.0/12', '192.0.0.0/24', '192.168.0.0/16', '198.18.0.0/15', '224.0.0.0/4',
  '240.0.0.0/4', '::/96', '2001::/32', '64:ff9b:1::/48', '2002::/16', 'fc00::/7', 'fe80::/10', 'ff00::/8', '64:ff9b::/96',
]) {
  const [address, prefix] = range.split('/');
  blocked.addSubnet(address, Number(prefix), isIP(address) === 6 ? 'ipv6' : 'ipv4');
}

export function blockedAddress(address: string) {
  return !isIP(address) || blocked.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4');
}

// Both registration and each attempt pass through the same policy. Check the
// raw authority too: URL canonicalizes alternative spellings of loopback.
export function webhookTarget(raw: string): URL | null {
  if (raw.length > 512 || /[\s\\#\x00-\x1f]/.test(raw) || !/^https?:\/\/[^/?@]+(?:[/?]|$)/i.test(raw)) return null;
  const url = URL.parse(raw);
  if (!url || url.username || url.password) return null;
  if (url.protocol === 'http:') {
    if (process.env.VERCEL !== undefined || process.env.CLAN_WEBHOOK_ALLOW_INSECURE_LOCALHOST !== 'true' ||
        !/^http:\/\/(localhost|127\.0\.0\.1):\d+(?:[/?]|$)/i.test(raw)) return null;
    url.hostname = '127.0.0.1';
    return url;
  }
  const host = url.hostname;
  if (url.protocol !== 'https:' || url.port || isIP(host) || host.length > 253 ||
      /(^|\.)(localhost|local|internal|vercel\.app|osrspb\.com)$/.test(host) ||
      !host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null;
  return url;
}

export function validateWebhookUrl(raw: string) {
  return webhookTarget(raw) !== null;
}

export type Lookup = (hostname: string) => Promise<{ address: string; family: number }[]>;
export type DeliveryResult = {
  status: number | null;
  error: 'http_status' | 'redirect_not_followed' | 'timeout' | 'blocked_address' |
    'dns_failed' | 'tls_failed' | 'connection_failed' | 'not_configured' | null;
};

export function sendWebhook(
  raw: string, body: string, headers: Record<string, string>, timeoutMs: number, lookup?: Lookup,
): Promise<DeliveryResult> {
  return attempt(raw, body, headers, timeoutMs, lookup);
}

export function getChallenge(raw: string, timeoutMs: number, lookup?: Lookup) {
  return attempt(raw, undefined, {}, timeoutMs, lookup);
}

async function attempt(
  raw: string, body: string | undefined, headers: Record<string, string>, timeoutMs: number,
  lookup: Lookup = host => resolve(host, { all: true }),
): Promise<DeliveryResult & { body?: string }> {
  const target = webhookTarget(raw);
  if (!target) return { status: null, error: 'blocked_address' };
  const transport = target.protocol === 'http:' ? http : https;
  return new Promise(resolveAttempt => {
    // Avoid pooled sockets and check DNS inside the connection itself. Local
    // development is pinned to a literal loopback address and bypasses DNS.
    let observedStatus: number | null = null;
    const request = transport.request(target, {
      method: body === undefined ? 'GET' : 'POST', agent: false,
      headers: body === undefined ? {} : {
        ...headers,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        'User-Agent': 'PBTracker-Webhooks/1.0 (+https://osrspb.com)',
      },
      lookup(host, options, callback) {
        void lookup(host).then(addresses => {
          if (!addresses.length) throw new Error('No DNS results');
          if (addresses.some(({ address }) => blockedAddress(address))) {
            callback(new Error('blocked_address'), '', 0);
            return;
          }
          if (options.all) callback(null, addresses);
          else callback(null, addresses[0].address, addresses[0].family);
        }).catch(() => callback(new Error('dns_failed'), '', 0));
      },
    }, response => {
      const status = response.statusCode!;
      observedStatus = status;
      if (body === undefined && status >= 200 && status < 300) {
        let data = Buffer.alloc(0);
        response.on('data', (chunk: Buffer) => {
          if (data.length + chunk.length > 1024) {
            clearTimeout(timer);
            resolveAttempt({ status, error: 'http_status' });
            response.destroy();
          } else data = Buffer.concat([data, chunk]);
        });
        response.on('error', () => {
          clearTimeout(timer);
          resolveAttempt({ status, error: 'connection_failed' });
        });
        response.on('end', () => {
          clearTimeout(timer);
          resolveAttempt({ status, error: null, body: data.toString() });
        });
        return;
      }
      clearTimeout(timer);
      response.destroy();
      resolveAttempt({
        status,
        error: status >= 200 && status < 300 ? null :
          status >= 300 && status < 400 ? 'redirect_not_followed' : 'http_status',
      });
    });
    const timer = setTimeout(() => {
      resolveAttempt({ status: observedStatus, error: 'timeout' });
      request.destroy();
    }, Math.min(timeoutMs, 5000));
    request.on('error', (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      const reason = error.message;
      resolveAttempt({
        status: observedStatus,
        error: reason === 'blocked_address' || reason === 'dns_failed' ? reason :
          /TLS|CERT|SSL|VERIFY|SELF_SIGNED/.test(error.code ?? '') ? 'tls_failed' : 'connection_failed',
      });
    });
    request.end(body);
  });
}
