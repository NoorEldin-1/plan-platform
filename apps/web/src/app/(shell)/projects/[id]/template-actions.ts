'use server';

import { revalidatePath } from 'next/cache';
import { toActionResult, type ActionResult } from '../../../../lib/api/org';
import type {
  TaskTemplate,
  TemplateBody,
  TemplateOccurrence,
} from '../../../../lib/api/task-templates';
import { getTaskTemplatesApi } from '../../../../lib/api/task-templates.server';
import type { TaskDetail } from '../../../../lib/api/tasks';

/** Server actions behind task templates and recurring tasks. The API re-checks every permission. */
async function run<T>(
  fn: (api: Awaited<ReturnType<typeof getTaskTemplatesApi>>) => Promise<T>,
): Promise<ActionResult<T>> {
  return toActionResult(async () => fn(await getTaskTemplatesApi()));
}

export async function listTaskTemplatesAction(
  projectId: string,
): Promise<ActionResult<TaskTemplate[]>> {
  return run((a) => a.listTemplates(projectId));
}

export async function createTaskTemplateAction(
  projectId: string,
  body: TemplateBody,
): Promise<ActionResult<TaskTemplate>> {
  return run((a) => a.createTemplate(projectId, body));
}

export async function updateTaskTemplateAction(
  id: string,
  body: Partial<TemplateBody> & { expectedVersion: number },
): Promise<ActionResult<TaskTemplate>> {
  return run((a) => a.updateTemplate(id, body));
}

export async function deleteTaskTemplateAction(
  id: string,
  expectedVersion: number,
): Promise<ActionResult<null>> {
  return run(async (a) => {
    await a.deleteTemplate(id, expectedVersion);
    return null;
  });
}

export async function listTemplateOccurrencesAction(
  id: string,
): Promise<ActionResult<TemplateOccurrence[]>> {
  return run((a) => a.listOccurrences(id));
}

/** Creates a task from a template; refreshes the task views of the project. */
export async function createTaskFromTemplateAction(
  id: string,
  body: { title?: string; dueDate?: string | null },
): Promise<ActionResult<TaskDetail>> {
  const res = await run((a) => a.createTaskFromTemplate(id, body));
  if (res.ok) revalidatePath('/projects/[id]', 'layout');
  return res;
}
