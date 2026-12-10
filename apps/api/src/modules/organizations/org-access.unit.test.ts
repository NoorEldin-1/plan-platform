import 'reflect-metadata';
import { HttpException } from '@nestjs/common';
import { DEFAULT_ROLES, type Principal } from '@plan/permissions';
import { updateDepartment } from '@plan/validation';
import { describe, expect, it } from 'vitest';
import { departmentResource, holdsAnywhere, visibleDepartments } from './authz.js';
import { decodeCursor, encodeCursor, toPage } from './pagination.js';
import { UuidPipe, ZodPipe } from './zod.pipe.js';

const ORG = '11111111-1111-4111-8111-111111111111';
const D1 = '22222222-2222-4222-8222-222222222222';
const D2 = '33333333-3333-4333-8333-333333333333';

const principal = (grants: Principal['grants'], over: Partial<Principal> = {}): Principal => ({
  userId: 'u',
  organizationId: ORG,
  status: 'active',
  membershipType: 'internal',
  grants,
  ...over,
});

describe('authz helpers', () => {
  const owner = principal([{ role: DEFAULT_ROLES.owner, scopeType: 'org', scopeId: ORG }]);
  const dm = principal([
    { role: DEFAULT_ROLES.department_manager, scopeType: 'department', scopeId: D1 },
  ]);
  const employee = principal([{ role: DEFAULT_ROLES.employee, scopeType: 'org', scopeId: ORG }]);

  it('holdsAnywhere sees permissions at any scope and nothing else', () => {
    expect(holdsAnywhere(owner, 'role.manage')).toBe(true);
    expect(holdsAnywhere(dm, 'member.read')).toBe(true);
    expect(holdsAnywhere(dm, 'role.manage')).toBe(false);
    expect(holdsAnywhere(employee, 'member.read')).toBe(false);
  });

  it('ignores inactive and client principals', () => {
    expect(holdsAnywhere({ ...owner, status: 'suspended' }, 'role.manage')).toBe(false);
    expect(holdsAnywhere({ ...owner, membershipType: 'client' }, 'role.manage')).toBe(false);
  });

  it('ignores expired grants', () => {
    const expired = principal([
      { role: DEFAULT_ROLES.owner, scopeType: 'org', scopeId: ORG, expiresAt: Date.now() - 1000 },
    ]);
    expect(holdsAnywhere(expired, 'role.manage')).toBe(false);
  });

  it('visibleDepartments is all, a list, or empty', () => {
    expect(visibleDepartments(owner, ['member.read'])).toBe('all');
    expect(visibleDepartments(dm, ['member.read'])).toEqual({ departmentIds: [D1] });
    expect(visibleDepartments(employee, ['member.read'])).toEqual({ departmentIds: [] });
  });

  it('builds department resources', () => {
    expect(departmentResource(ORG, D2).scopes).toEqual([{ type: 'department', id: D2 }]);
    expect(departmentResource(ORG, null).scopes).toEqual([]);
  });
});

describe('pagination', () => {
  it('round-trips cursors and rejects garbage', () => {
    const row = { id: D1, createdAt: new Date('2026-01-02T03:04:05.678Z') };
    expect(decodeCursor(encodeCursor(row))).toEqual(row);
    expect(decodeCursor(undefined)).toBeUndefined();
    for (const bad of [
      '%%%',
      Buffer.from('{}').toString('base64url'),
      Buffer.from('nope').toString('base64url'),
    ]) {
      expect(() => decodeCursor(bad)).toThrow(HttpException);
    }
  });

  it('cuts the extra row and sets nextCursor only when more exist', () => {
    const rows = [1, 2, 3].map((n) => ({ id: `id${n}`, createdAt: new Date(n * 1000) }));
    const page = toPage(rows, 2);
    expect(page.items).toHaveLength(2);
    expect(decodeCursor(page.nextCursor!)!.id).toBe('id2');
    expect(toPage(rows, 3).nextCursor).toBeNull();
  });
});

describe('pipes', () => {
  it('ZodPipe answers 422 with field errors', () => {
    const pipe = new ZodPipe(updateDepartment);
    try {
      pipe.transform({ name: '' });
      throw new Error('should fail');
    } catch (e) {
      const ex = e as HttpException;
      expect(ex.getStatus()).toBe(422);
      expect(ex.getResponse()).toMatchObject({
        code: 'VALIDATION_FAILED',
        details: { fields: { name: expect.any(Array), expectedUpdatedAt: expect.any(Array) } },
      });
    }
  });

  it('UuidPipe answers 400 for malformed ids and lowercases valid ones', () => {
    const pipe = new UuidPipe();
    expect(() => pipe.transform('abc')).toThrow(HttpException);
    expect(pipe.transform(D1.toUpperCase())).toBe(D1);
  });
});
