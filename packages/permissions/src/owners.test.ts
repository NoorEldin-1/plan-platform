import { describe, expect, it } from 'vitest';
import {
  checkOwnerProtection,
  countActiveOwners,
  explainOwnershipTransfer,
  isActiveOwner,
  wouldRemoveLastOwner,
  type MembershipSnapshot,
} from './owners.js';
import { DEFAULT_ROLES } from './roles.js';
import { ORG, OTHER_ORG, grantAt, principalWith } from './testing.fixtures.js';

const member = (
  id: string,
  role: 'owner' | 'employee' | 'executive' = 'owner',
  overrides: Partial<MembershipSnapshot> = {},
): MembershipSnapshot => ({
  ...principalWith([grantAt(role, 'org')], { userId: `u-${id}` }),
  membershipId: id,
  ...overrides,
});

describe('isActiveOwner / countActiveOwners', () => {
  it('counts only active internal org-scope owners', () => {
    const members = [
      member('a'),
      member('b', 'employee'),
      member('c', 'owner', { status: 'suspended' }),
      member('d', 'owner', { membershipType: 'client' }),
      member('e', 'owner', { grants: [grantAt('owner', 'workspace')] }),
      member('f', 'owner', { grants: [grantAt('owner', 'org', OTHER_ORG)] }),
      member('g', 'owner', { organizationId: OTHER_ORG }),
      member('h', 'owner', { grants: [grantAt('owner', 'org', ORG, { expiresAt: '2000-01-01' })] }),
    ];
    expect(countActiveOwners(ORG, members)).toBe(1);
    expect(isActiveOwner(members[0]!)).toBe(true);
    expect(isActiveOwner(members[1]!)).toBe(false);
  });

  it('keys on the transfer permission, not the role name', () => {
    const custom = { key: 'co-owner', permissions: ['org.transfer_ownership'] };
    expect(isActiveOwner(principalWith([grantAt(custom, 'org')]))).toBe(true);
    const renamed = { ...DEFAULT_ROLES.employee, key: 'owner' };
    expect(isActiveOwner(principalWith([grantAt(renamed, 'org')]))).toBe(false);
  });

  it('tolerates missing grants and malformed grant entries', () => {
    expect(
      isActiveOwner({
        organizationId: ORG,
        status: 'active',
        membershipType: 'internal',
        grants: undefined as never,
      }),
    ).toBe(false);
    expect(isActiveOwner(principalWith([null as never, { role: null } as never]))).toBe(false);
  });
});

describe('last-owner protection', () => {
  const sole = [member('a'), member('b', 'employee')];
  const pair = [member('a'), member('b')];

  it.each([
    ['suspend', { status: 'suspended' as const }],
    ['remove', { status: 'removed' as const }],
    ['demote (replace grants)', { grants: [grantAt('employee', 'org')] }],
    ['convert to client', { membershipType: 'client' as const }],
    ['drop all grants', { grants: [] }],
  ])('blocks the sole owner from being %s', (_n, patch) => {
    expect(checkOwnerProtection(ORG, sole, 'a', patch)).toMatchObject({
      allowed: false,
      reason: 'last_owner',
    });
    expect(wouldRemoveLastOwner(ORG, sole, 'a', patch)).toBe(true);
  });

  it('allows the same changes when another active owner remains', () => {
    expect(checkOwnerProtection(ORG, pair, 'a', { status: 'suspended' }).allowed).toBe(true);
    expect(wouldRemoveLastOwner(ORG, pair, 'a', { grants: [] })).toBe(false);
  });

  it('does not count a suspended co-owner as a remaining owner', () => {
    const members = [member('a'), member('b', 'owner', { status: 'suspended' })];
    expect(wouldRemoveLastOwner(ORG, members, 'a', { status: 'removed' })).toBe(true);
  });

  it('allows changes to non-owners and harmless changes to owners', () => {
    expect(wouldRemoveLastOwner(ORG, sole, 'b', { status: 'suspended' })).toBe(false);
    expect(wouldRemoveLastOwner(ORG, sole, 'a', { status: 'active' })).toBe(false);
    expect(wouldRemoveLastOwner(ORG, sole, 'a', { status: undefined, grants: undefined })).toBe(
      false,
    );
  });

  it('does not block fixing an org that already has no owner', () => {
    const none = [member('a', 'employee')];
    expect(checkOwnerProtection(ORG, none, 'a', { status: 'suspended' }).allowed).toBe(true);
  });

  it('denies unknown memberships and ignores other organizations', () => {
    expect(checkOwnerProtection(ORG, sole, 'zzz', {})).toMatchObject({
      allowed: false,
      reason: 'unknown_membership',
    });
    const foreign = [...sole, member('x', 'owner', { organizationId: OTHER_ORG })];
    expect(checkOwnerProtection(ORG, foreign, 'x', { status: 'removed' }).reason).toBe(
      'unknown_membership',
    );
    expect(wouldRemoveLastOwner(ORG, foreign, 'a', { status: 'removed' })).toBe(true);
  });

  it('does not mutate the member list', () => {
    const before = JSON.stringify(sole);
    checkOwnerProtection(ORG, sole, 'a', { status: 'removed' });
    expect(JSON.stringify(sole)).toBe(before);
  });
});

describe('ownership transfer', () => {
  const owner = principalWith([grantAt('owner', 'org')], { userId: 'u-a' });
  const successor = principalWith([grantAt('executive', 'org')], { userId: 'u-b' });

  it('needs an owner actor and an active internal successor', () => {
    expect(explainOwnershipTransfer(owner, successor).allowed).toBe(true);
    expect(explainOwnershipTransfer(successor, owner)).toMatchObject({
      allowed: false,
      reason: 'no_matching_grant',
    });
  });

  it.each([
    ['suspended', { status: 'suspended' as const }],
    ['invited', { status: 'invited' as const }],
    ['a client', { membershipType: 'client' as const }],
    ['another org', { organizationId: OTHER_ORG }],
    ['the actor themself', { userId: 'u-a' }],
  ])('rejects a successor who is %s', (_n, override) => {
    expect(explainOwnershipTransfer(owner, { ...successor, ...override })).toMatchObject({
      allowed: false,
      reason: 'successor_invalid',
    });
  });

  it('rejects missing and malformed successors', () => {
    expect(explainOwnershipTransfer(owner, null as never).reason).toBe('successor_invalid');
    expect(explainOwnershipTransfer(owner, { ...successor, userId: '' }).reason).toBe(
      'successor_invalid',
    );
  });

  it('denies suspended actors', () => {
    expect(explainOwnershipTransfer({ ...owner, status: 'suspended' }, successor).reason).toBe(
      'membership_not_active',
    );
  });
});
