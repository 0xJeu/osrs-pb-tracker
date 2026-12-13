import { randomInt } from 'node:crypto';
import { validateWebhookUrl } from './clanTransport.js';

const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export function normalizeCode(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 32) return null;
  const code = raw.trim().toUpperCase().replace(/[ -]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  return code.length === 8 && [...code].every(char => alphabet.includes(char)) ? code : null;
}

export function generateCode(): string {
  return Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join('');
}

export function displayCode(code: string): string {
  return code.slice(0, 4) + '-' + code.slice(4);
}

export function normalizeLegacyUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 256 || !validateWebhookUrl(raw)) return null;
  const url = new URL(raw);
  return url.origin + url.pathname.replace(/\/+$/, '') + url.search;
}
