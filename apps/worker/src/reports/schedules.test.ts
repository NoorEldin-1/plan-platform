import { Prisma } from '@plan/database';
import { ReportError } from '@plan/reports';
import { describe, expect, it } from 'vitest';
import { PermanentDeliveryError } from '../errors.js';
import { deterministicId, isTransient } from './schedules.js';

describe('deterministicId', () => {
  it('is a stable, well-formed UUID per run and differs between runs', () => {
    const a = deterministicId('report-run:1');
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(deterministicId('report-run:1')).toBe(a);
    expect(deterministicId('report-run:2')).not.toBe(a);
  });
});

describe('isTransient', () => {
  const known = (code: string) =>
    new Prisma.PrismaClientKnownRequestError('x', { code, clientVersion: 'test' });
  it('treats unknown, network and connection errors as transient', () => {
    expect(isTransient(new Error('object store timeout'))).toBe(true);
    expect(isTransient(known('P2024'))).toBe(true); // pool timeout
    expect(isTransient(known('P2034'))).toBe(true); // serialization failure
  });
  it('treats report errors and constraint violations as permanent', () => {
    expect(isTransient(new ReportError('unknown_report_type', 'x'))).toBe(false);
    expect(isTransient(new PermanentDeliveryError('x'))).toBe(false);
    expect(isTransient(known('P2002'))).toBe(false);
    expect(isTransient(known('P2003'))).toBe(false);
    expect(isTransient(known('P2025'))).toBe(false);
  });
});
