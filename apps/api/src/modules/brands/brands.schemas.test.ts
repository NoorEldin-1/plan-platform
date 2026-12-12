import { describe, expect, it } from 'vitest';
import {
  addBrandMemberBody,
  brandListQuery,
  createBrandBody,
  isValidTimeZone,
  normalizeTimeZone,
  updateBrandBody,
} from './brands.schemas.js';

describe('brand schemas', () => {
  it('accepts IANA zones and rejects unknown ones', () => {
    expect(isValidTimeZone('Africa/Cairo')).toBe(true);
    expect(isValidTimeZone('UTC')).toBe(true);
    expect(isValidTimeZone('Mars/Olympus')).toBe(false);
    expect(isValidTimeZone('')).toBe(false);
  });

  it('normalizes to the canonical id and rejects offsets, abbreviations and junk', () => {
    expect(normalizeTimeZone('africa/cairo')).toBe('Africa/Cairo');
    expect(normalizeTimeZone('ASIA/RIYADH')).toBe('Asia/Riyadh');
    expect(normalizeTimeZone('utc')).toBe('UTC');
    // aliases resolve to the runtime's canonical id, and normalizing twice changes nothing
    const alias = normalizeTimeZone('America/Argentina/Buenos_Aires');
    expect(alias).not.toBeNull();
    expect(normalizeTimeZone(alias as string)).toBe(alias);
    for (const bad of [
      '+05:00',
      'UTC+3',
      'EST',
      'CET',
      'GMT',
      'Cairo',
      'Africa/Nowhere',
      '../x',
      '',
    ]) {
      expect(normalizeTimeZone(bad), bad).toBeNull();
    }
    expect(createBrandBody.parse({ name: 'x', timezone: ' europe/london ' }).timezone).toBe(
      'Europe/London',
    );
  });

  it('creates with a trimmed name and a valid timezone', () => {
    const r = createBrandBody.parse({ name: '  Acme ', timezone: 'Asia/Riyadh' });
    expect(r.name).toBe('Acme');
  });

  it.each([
    { name: ' ', timezone: 'UTC' },
    { name: 'x', timezone: 'Nope/Zone' },
    { name: 'x' },
    { name: 'x', timezone: 'UTC', extra: 1 },
    { name: 'x'.repeat(121), timezone: 'UTC' },
  ])('rejects %j', (body) => {
    expect(createBrandBody.safeParse(body).success).toBe(false);
  });

  it('update needs expectedVersion and a known status', () => {
    expect(updateBrandBody.safeParse({ name: 'x' }).success).toBe(false);
    expect(updateBrandBody.safeParse({ expectedVersion: 1, status: 'weird' }).success).toBe(false);
    expect(updateBrandBody.safeParse({ expectedVersion: 1, status: 'archived' }).success).toBe(
      true,
    );
  });

  it('lists active brands by default and lowercases member ids', () => {
    expect(brandListQuery.parse({}).status).toBe('active');
    const id = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';
    expect(addBrandMemberBody.parse({ membershipId: id }).membershipId).toBe(id.toLowerCase());
  });
});
