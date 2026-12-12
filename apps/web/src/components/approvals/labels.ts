import type { BadgeTone, IconName } from '@plan/ui';
import type { RequestStatus } from '../../lib/api/approvals';

export const REQUEST_TONE: Record<RequestStatus, BadgeTone> = {
  pending: 'dark',
  approved: 'green',
  rejected: 'red',
  changes_requested: 'amber',
  cancelled: 'gray',
  superseded: 'gray',
};

export const STEP_TONE: Record<string, BadgeTone> = {
  waiting: 'gray',
  active: 'dark',
  approved: 'green',
  rejected: 'red',
  changes_requested: 'amber',
  skipped: 'gray',
  closed: 'gray',
};

export const DECISION_ICON: Record<string, IconName> = {
  approve: 'check',
  reject: 'x',
  request_changes: 'edit',
};
export const DECISION_TONE: Record<string, 'green' | 'red' | 'amber'> = {
  approve: 'green',
  reject: 'red',
  request_changes: 'amber',
};

/** Error codes the decision API answers with when the request moved on while the approver was reading it. */
export const STALE_CODES: ReadonlySet<string> = new Set([
  'STALE_REVISION',
  'REQUEST_NOT_PENDING',
  'STEP_NOT_ACTIVE',
  'ALREADY_DECIDED',
]);

export const shortId = (id: string): string => id.slice(0, 8);
