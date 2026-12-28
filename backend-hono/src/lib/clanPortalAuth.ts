import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const sessionSeconds = 7 * 86400;
export const retentionMs = 30 * 86400000;

export function validSecret(value: string | undefined) {
  if (!value || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return false;
  const bytes = Buffer.from(value, 'base64');
  const encoded = bytes.toString('base64');
  return bytes.length >= 32 && (value === encoded || value === encoded.replace(/=+$/, ''));
}

export function portalConfigured() {
  return validSecret(process.env.CLAN_PORTAL_SESSION_SECRET) && validSecret(process.env.CLAN_WEBHOOK_SIGNING_MASTER_KEY);
}

export function ownerKey(id: number) {
  return `pbto_${id}_${randomBytes(32).toString('base64url')}`;
}

export function parseOwnerKey(value: unknown) {
  const match = typeof value === 'string' && /^pbto_([1-9]\d{0,9})_[A-Za-z0-9_-]{43}$/.exec(value);
  return match && Number(match[1]) <= 2147483647 ? Number(match[1]) : null;
}

export function womGroup(value: unknown) {
  const url = typeof value === 'string' && URL.parse(value.trim());
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.port ||
      !['wiseoldman.net', 'www.wiseoldman.net'].includes(url.hostname)) return null;
  const match = /^\/groups\/([1-9][0-9]{0,9})(?:\/.*)?$/.exec(url.pathname);
  return match && Number(match[1]) <= 2147483647 ? Number(match[1]) : null;
}

export function validSlug(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9-]{3,40}$/.test(value);
}

export function deriveSlug(name: string) {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
  return validSlug(slug) ? slug : null;
}

function signature(payload: string) {
  return createHmac('sha256', process.env.CLAN_PORTAL_SESSION_SECRET!).update(payload).digest('hex');
}

export function createSession(id: number, epoch: number, now: Date) {
  const expires = Math.floor(+now / 1000) + sessionSeconds;
  const payload = `v1.${id}.${epoch}.${expires}.${randomBytes(18).toString('base64url')}`;
  return payload + '.' + signature(payload);
}

export function verifySession(value: string | undefined, now: Date) {
  const parts = value?.split('.');
  if (!parts || parts.length !== 6 || parts[0] !== 'v1' || !/^[a-f0-9]{64}$/.test(parts[5])) return null;
  const expires = Number(parts[3]);
  if (!Number.isSafeInteger(expires) || expires * 1000 <= +now ||
      !timingSafeEqual(Buffer.from(parts[5]), Buffer.from(signature(parts.slice(0, 5).join('.'))))) return null;
  return { id: Number(parts[1]), epoch: Number(parts[2]) };
}
