'use server';

import type { ActionResult } from '../../../lib/api/org';
import { toActionResult } from '../../../lib/api/org';
import type { FileItem } from '../../../lib/api/files';
import { getFilesApi } from '../../../lib/api/files.server';
import type {
  HistoryEntry,
  SubmitBody,
  Submission,
  TransitionBody,
} from '../../../lib/api/task-workflow';
import { getTaskWorkflowApi } from '../../../lib/api/task-workflow.server';

/** Server actions behind the task status control and submit dialog: the API re-checks every permission. */
export async function transitionTaskAction(
  taskId: string,
  body: TransitionBody,
): Promise<ActionResult<{ entry: HistoryEntry }>> {
  return toActionResult(async () => {
    const { entry } = await (await getTaskWorkflowApi()).transition(taskId, body);
    return { entry };
  });
}

export async function submitTaskAction(
  taskId: string,
  body: SubmitBody,
): Promise<ActionResult<{ submission: Submission }>> {
  return toActionResult(async () => {
    const { submission } = await (await getTaskWorkflowApi()).submit(taskId, body);
    return { submission };
  });
}

/** Files attached to the task: the candidates for a submission (only clean ones can be frozen). */
export async function listTaskFilesAction(taskId: string): Promise<ActionResult<FileItem[]>> {
  return toActionResult(async () =>
    (await getFilesApi()).listFiles({ resourceType: 'task', resourceId: taskId }),
  );
}
