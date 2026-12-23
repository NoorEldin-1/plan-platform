'use server';

import { toActionResult, type ActionResult } from '../../../../lib/api/org';
import type { SavedView, SavedViewInput } from '../../../../lib/api/saved-views';
import { getSavedViewsApi } from '../../../../lib/api/saved-views.server';
import type { AvailableTransition } from '../../../../lib/api/task-workflow';
import { getTaskWorkflowApi } from '../../../../lib/api/task-workflow.server';

/** Server actions behind the project views. The API re-checks every permission, version and workflow rule. */

export interface TaskMoves {
  taskId: string;
  version: number;
  transitions: AvailableTransition[];
  /** Finished by a formal approval, not by whoever reviews it. */
  approvalRequired?: boolean;
}

/** The moves the caller may make on one task right now (`GET /tasks/:id/workflow`): what a board may offer. */
export async function getTaskMovesAction(taskId: string): Promise<ActionResult<TaskMoves>> {
  return toActionResult(async () => {
    const w = await (await getTaskWorkflowApi()).getWorkflow(taskId);
    return {
      taskId,
      version: w.version,
      transitions: w.transitions,
      approvalRequired: w.approvalRequired,
    };
  });
}

export async function createSavedViewAction(
  projectId: string,
  input: SavedViewInput,
): Promise<ActionResult<SavedView>> {
  return toActionResult(async () => (await getSavedViewsApi()).create(projectId, input));
}

export async function updateSavedViewAction(
  id: string,
  expectedVersion: number,
  input: Partial<SavedViewInput>,
): Promise<ActionResult<SavedView>> {
  return toActionResult(async () => (await getSavedViewsApi()).update(id, expectedVersion, input));
}

export async function deleteSavedViewAction(
  id: string,
  expectedVersion: number,
): Promise<ActionResult<null>> {
  return toActionResult(async () => {
    await (await getSavedViewsApi()).remove(id, expectedVersion);
    return null;
  });
}
