import { describe, expect, it } from 'vitest';
import { createInvitationSchema, listInvitationsSchema, parseWith } from './invitations.schemas.js';

const roleId = '11111111-1111-4111-8111-111111111111';
const deptId = '22222222-2222-4222-8222-222222222222';

describe('createInvitationSchema', () => {
  it('trims and lower-cases the e-mail', () => {
    expect(parseWith(createInvitationSchema, { email: '  Jane@Example.COM ', roleId }).email).toBe(
      'jane@example.com',
    );
  });

  it.each([
    ['no @', { email: 'jane.example.com', roleId }],
    ['header injection', { email: 'a@b.co\r\nBcc: x@y.zz', roleId }],
    ['angle brackets', { email: 'Jane <jane@example.com>', roleId }],
    ['too long', { email: `${'a'.repeat(250)}@example.com`, roleId }],
    ['bad role', { email: 'a@example.com', roleId: 'x' }],
    ['unknown key', { email: 'a@example.com', roleId, organizationId: roleId }],
    ['lifetime 0', { email: 'a@example.com', roleId, expiresInDays: 0 }],
    ['lifetime 31', { email: 'a@example.com', roleId, expiresInDays: 31 }],
    ['non integer lifetime', { email: 'a@example.com', roleId, expiresInDays: 2.5 }],
    ['locale', { email: 'a@example.com', roleId, locale: 'fr' }],
    [
      'org scope with id',
      { email: 'a@example.com', roleId, scope: { type: 'organization', id: deptId } },
    ],
    ['department without id', { email: 'a@example.com', roleId, scope: { type: 'department' } }],
    ['project scope', { email: 'a@example.com', roleId, scope: { type: 'project', id: deptId } }],
    [
      'unknown scope key',
      { email: 'a@example.com', roleId, scope: { type: 'department', id: deptId, x: 1 } },
    ],
  ])('rejects %s with a 422', (_name, body) => {
    expect(() => parseWith(createInvitationSchema, body)).toThrowError(
      expect.objectContaining({ status: 422 }),
    );
  });

  it('accepts a department scope and a lifetime', () => {
    const parsed = parseWith(createInvitationSchema, {
      email: 'a@example.com',
      roleId,
      scope: { type: 'department', id: deptId },
      expiresInDays: 14,
      locale: 'ar',
    });
    expect(parsed).toMatchObject({
      scope: { type: 'department', id: deptId },
      expiresInDays: 14,
      locale: 'ar',
    });
  });
});

describe('listInvitationsSchema', () => {
  it('applies defaults and coerces numbers from the query string', () => {
    expect(parseWith(listInvitationsSchema, {})).toEqual({ status: 'all', limit: 50, offset: 0 });
    expect(
      parseWith(listInvitationsSchema, { limit: '10', offset: '5', status: 'pending' }),
    ).toEqual({ status: 'pending', limit: 10, offset: 5 });
    expect(() => parseWith(listInvitationsSchema, { limit: '1000' })).toThrow();
  });
});
