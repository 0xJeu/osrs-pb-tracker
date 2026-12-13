import { expect, it } from 'vitest';
import { displayCode, generateCode, normalizeCode, normalizeLegacyUrl } from '../../src/lib/clanCode.js';

it('normalizes Crockford codes and rejects malformed or oversized input', () => {
  expect(normalizeCode(' k7qm-2xra ')).toBe('K7QM2XRA');
  expect(normalizeCode('o I l0-1234')).toBe('01101234');
  for (const invalid of ['1234567', '123456789', '1234567U', '12345678\0', ' '.repeat(25) + '12345678', 12345678, null]) {
    expect(normalizeCode(invalid)).toBeNull();
  }
});

it('generates eight alphabet characters and round-trips display form', () => {
  for (let i = 0; i < 100; i++) {
    const code = generateCode();
    expect(code).toMatch(/^[0123456789ABCDEFGHJKMNPQRSTVWXYZ]{8}$/);
    expect(normalizeCode(displayCode(code))).toBe(code);
  }
});

it('canonicalizes legacy host and port but keeps path case and query intact', () => {
  expect(normalizeLegacyUrl('HTTPS://Bot.Example.com:443/Pb///?x=2')).toBe('https://bot.example.com/Pb?x=2');
  for (const invalid of [null, 'bad', 'https://bot.example.com/' + 'x'.repeat(256)]) {
    expect(normalizeLegacyUrl(invalid)).toBeNull();
  }
});
