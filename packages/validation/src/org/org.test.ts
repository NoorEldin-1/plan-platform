import { describe, expect, it } from 'vitest';
import {
  createGrant,
  createRole,
  memberListQuery,
  transferOwnership,
  updateOrganization,
  updateRole,
} from './index.js';

const id = '3f2b8c1e-7d44-4b7a-9a52-0d9a6a1f2c11';
const stamp = '2026-01-01T00:00:00.000Z';

describe('org validation', () => {
  it('requires a change and a version for organization updates', () => {
    expect(updateOrganization.safeParse({ expectedUpdatedAt: stamp }).success).toBe(false);
    expect(updateOrganization.safeParse({ name: 'A' }).success).toBe(false);
    expect(updateOrganization.safeParse({ name: ' A ', expectedUpdatedAt: stamp }).data?.name).toBe(
      'A',
    );
    expect(
      updateOrganization.safeParse({ timeZone: 'Africa/Cairo', expectedUpdatedAt: stamp }).success,
    ).toBe(true);
    expect(
      updateOrganization.safeParse({ timeZone: 'Nope/Zone', expectedUpdatedAt: stamp }).success,
    ).toBe(false);
    expect(
      updateOrganization.safeParse({ defaultLocale: 'fr', expectedUpdatedAt: stamp }).success,
    ).toBe(false);
    expect(
      updateOrganization.safeParse({ name: 'A', slug: 'x', expectedUpdatedAt: stamp }).success,
    ).toBe(false);
  });

  it('ties scopeId to the scope type', () => {
    expect(createGrant.safeParse({ roleId: id, scopeType: 'organization' }).success).toBe(true);
    expect(
      createGrant.safeParse({ roleId: id, scopeType: 'organization', scopeId: id }).success,
    ).toBe(false);
    expect(createGrant.safeParse({ roleId: id, scopeType: 'department' }).success).toBe(false);
    expect(
      createGrant.safeParse({ roleId: id, scopeType: 'department', scopeId: id }).success,
    ).toBe(true);
    expect(createGrant.safeParse({ roleId: id, scopeType: 'project', scopeId: id }).success).toBe(
      false,
    );
  });

  it('normalizes role permissions', () => {
    const parsed = createRole.parse({
      name: 'R',
      permissions: ['task.read', 'task.read', 'project.read'],
    });
    expect(parsed.permissions).toEqual(['task.read', 'project.read']);
    expect(createRole.safeParse({ name: 'R', permissions: ['BAD KEY'] }).success).toBe(false);
    expect(updateRole.safeParse({ expectedUpdatedAt: stamp }).success).toBe(false);
  });

  it('demands the typed confirmation word for ownership transfer', () => {
    expect(
      transferOwnership.safeParse({ successorMembershipId: id, confirm: 'TRANSFER' }).success,
    ).toBe(true);
    expect(
      transferOwnership.safeParse({ successorMembershipId: id, confirm: 'transfer' }).success,
    ).toBe(false);
  });

  it('bounds list queries', () => {
    expect(memberListQuery.parse({}).limit).toBe(25);
    expect(memberListQuery.parse({ limit: '10' }).limit).toBe(10);
    expect(memberListQuery.safeParse({ limit: '1000' }).success).toBe(false);
    expect(memberListQuery.safeParse({ status: 'removed' }).success).toBe(false);
  });
});
