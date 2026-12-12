import { describe, expect, it } from 'vitest';
import { delegation } from './fixtures.js';
import { findEffectiveDelegation, isDelegationEffective } from './delegation.js';

const now = new Date('2026-12-12T09:00:00.000Z');
const q = { actorId: 'd', approverId: 'a', resourceType: 'purchase', now };

describe('isDelegationEffective', () => {
  it('accepts a delegation inside its window', () => {
    expect(isDelegationEffective(delegation(), q)).toBe(true);
  });
  it('rejects the wrong delegate or delegator', () => {
    expect(isDelegationEffective(delegation({ delegateId: 'x' }), q)).toBe(false);
    expect(isDelegationEffective(delegation({ delegatorId: 'x' }), q)).toBe(false);
  });
  it('rejects self delegation', () => {
    expect(
      isDelegationEffective(delegation({ delegatorId: 'a', delegateId: 'a' }), {
        ...q,
        actorId: 'a',
      }),
    ).toBe(false);
  });
  it('start is inclusive, end is exclusive', () => {
    expect(isDelegationEffective(delegation({ startsAt: now }), q)).toBe(true);
    expect(isDelegationEffective(delegation({ startsAt: new Date(now.getTime() + 1) }), q)).toBe(
      false,
    );
    expect(isDelegationEffective(delegation({ endsAt: new Date(now.getTime() + 1) }), q)).toBe(
      true,
    );
    expect(isDelegationEffective(delegation({ endsAt: now }), q)).toBe(false);
    expect(isDelegationEffective(delegation({ endsAt: new Date(now.getTime() - 1) }), q)).toBe(
      false,
    );
  });
  it('rejects a revoked delegation (revocation at or before now), accepts a future revocation', () => {
    expect(
      isDelegationEffective(delegation({ revokedAt: new Date(now.getTime() - 1000) }), q),
    ).toBe(false);
    expect(isDelegationEffective(delegation({ revokedAt: now }), q)).toBe(false);
    expect(
      isDelegationEffective(delegation({ revokedAt: new Date(now.getTime() + 1000) }), q),
    ).toBe(true);
  });
  it('limits to the eligible resource types when given', () => {
    expect(isDelegationEffective(delegation({ resourceTypes: ['purchase'] }), q)).toBe(true);
    expect(isDelegationEffective(delegation({ resourceTypes: ['timesheet'] }), q)).toBe(false);
  });
});

describe('findEffectiveDelegation', () => {
  it('returns the first effective one', () => {
    const list = [
      delegation({ id: 'old', endsAt: new Date('2026-01-01') }),
      delegation({ id: 'ok' }),
    ];
    expect(findEffectiveDelegation(list, q)?.id).toBe('ok');
    expect(findEffectiveDelegation([], q)).toBeUndefined();
  });
});
