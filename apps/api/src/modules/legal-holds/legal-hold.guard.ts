import type { Tx } from '@plan/database';
import { conflict } from '../organizations/errors.js';

export const LEGAL_HOLD_ERROR = {
  ACTIVE: 'LEGAL_HOLD_ACTIVE',
  SUBJECT_NOT_FOUND: 'LEGAL_HOLD_SUBJECT_NOT_FOUND',
  ALREADY_HELD: 'LEGAL_HOLD_ALREADY_PLACED',
  RELEASED: 'LEGAL_HOLD_RELEASED',
} as const;

export interface HoldSubject {
  /** Data of this project is held (project hold). */
  projectId?: string | null | undefined;
  /** Data of these users is held (user hold): the author, the owner or the person the data is about. */
  userIds?: readonly (string | null | undefined)[];
}

/**
 * Refuses a deletion while a legal hold covers the data (409 `LEGAL_HOLD_ACTIVE`). Call it inside the transaction of
 * the deletion, before anything is changed. The check reads under the tenant's row level security, so a hold of
 * another organization is never seen.
 */
export async function assertNoLegalHold(
  tx: Tx,
  organizationId: string,
  subject: HoldSubject,
): Promise<void> {
  const userIds = (subject.userIds ?? []).filter((u): u is string => typeof u === 'string');
  const or = [
    ...(subject.projectId ? [{ scope: 'project', projectId: subject.projectId }] : []),
    ...(userIds.length ? [{ scope: 'user', userId: { in: userIds } }] : []),
  ];
  if (or.length === 0) return;
  const hold = await tx.legalHold.findFirst({
    where: { organizationId, status: 'active', OR: or },
    select: { id: true, scope: true },
  });
  if (hold)
    throw conflict(LEGAL_HOLD_ERROR.ACTIVE, 'A legal hold covers this data; it cannot be deleted', {
      holdId: hold.id,
      scope: hold.scope,
    });
}
