import type { Tx } from '@plan/database';
import { describe, expect, it, vi } from 'vitest';
import { assertNoLegalHold } from './legal-hold.guard.js';

const tx = (hold: { id: string; scope: string } | null) => {
  const findFirst = vi.fn(async () => hold);
  return { tx: { legalHold: { findFirst } } as unknown as Tx, findFirst };
};

describe('assertNoLegalHold', () => {
  it('passes without a query when there is nothing to check', async () => {
    const { tx: t, findFirst } = tx(null);
    await assertNoLegalHold(t, 'org', {});
    await assertNoLegalHold(t, 'org', { projectId: null, userIds: [null, undefined] });
    expect(findFirst).not.toHaveBeenCalled();
  });

  it('asks for an active hold of the project or of any of the users, inside the organization', async () => {
    const { tx: t, findFirst } = tx(null);
    await assertNoLegalHold(t, 'org', { projectId: 'p1', userIds: ['u1', null, 'u2'] });
    expect(findFirst).toHaveBeenCalledWith({
      where: {
        organizationId: 'org',
        status: 'active',
        OR: [
          { scope: 'project', projectId: 'p1' },
          { scope: 'user', userId: { in: ['u1', 'u2'] } },
        ],
      },
      select: { id: true, scope: true },
    });
  });

  it('refuses with 409 LEGAL_HOLD_ACTIVE and says which hold', async () => {
    const { tx: t } = tx({ id: 'h1', scope: 'project' });
    await expect(assertNoLegalHold(t, 'org', { projectId: 'p1' })).rejects.toMatchObject({
      status: 409,
      response: { code: 'LEGAL_HOLD_ACTIVE', details: { holdId: 'h1', scope: 'project' } },
    });
  });
});
