'use client';

import { isReplayable, type Run } from '../../lib/api/automation';
import { hasPermission } from '../../lib/permissions';
import { ReplayButton } from './replay-button';

/**
 * The replay control of a run page: shown only to holders of `automation.replay`, and only for a run that can be
 * replayed (failed, blocked or cancelled, never an intake-cap marker). The API enforces both again.
 */
export function ReplayGate({
  permissions,
  run,
}: {
  permissions: readonly string[];
  run: Pick<Run, 'id' | 'workflowId' | 'status' | 'trigger'>;
}) {
  if (!hasPermission(permissions, 'automation.replay') || !isReplayable(run)) return null;
  return <ReplayButton runId={run.id} workflowId={run.workflowId} />;
}
