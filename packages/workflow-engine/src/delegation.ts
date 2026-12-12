import type { DelegationContext } from './types.js';

export interface DelegationQuery {
  actorId: string;
  approverId: string;
  resourceType: string;
  now: Date;
}

/** Is `delegation` a valid grant for `actorId` to act for `approverId` right now on this resource type? */
export function isDelegationEffective(delegation: DelegationContext, q: DelegationQuery): boolean {
  if (delegation.delegatorId !== q.approverId) return false;
  if (delegation.delegateId !== q.actorId) return false;
  if (delegation.delegatorId === delegation.delegateId) return false;
  if (delegation.revokedAt && delegation.revokedAt.getTime() <= q.now.getTime()) return false;
  if (q.now.getTime() < delegation.startsAt.getTime()) return false;
  // end is exclusive: a delegation ending at T no longer applies at T
  if (q.now.getTime() >= delegation.endsAt.getTime()) return false;
  if (delegation.resourceTypes.length > 0 && !delegation.resourceTypes.includes(q.resourceType))
    return false;
  return true;
}

/** First effective delegation, or undefined. */
export function findEffectiveDelegation(
  delegations: readonly DelegationContext[],
  q: DelegationQuery,
): DelegationContext | undefined {
  return delegations.find((d) => isDelegationEffective(d, q));
}
