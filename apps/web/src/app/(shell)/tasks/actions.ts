'use server';

import { toActionResult, type ActionResult } from '../../../lib/api/org';
import type {
  BulkTaskBody,
  BulkTasksResponse,
  ChecklistItem,
  CreateTaskBody,
  TaskDetail,
  UpdateTaskBody,
} from '../../../lib/api/tasks';
import { getTasksApi } from '../../../lib/api/tasks.server';

/** Server actions behind the task screens: run with the session's token, and the API re-checks every permission. */
const run = <T>(
  fn: (api: Awaited<ReturnType<typeof getTasksApi>>) => Promise<T>,
): Promise<ActionResult<T>> => toActionResult(async () => fn(await getTasksApi()));

export async function updateTaskAction(
  id: string,
  body: UpdateTaskBody,
): Promise<ActionResult<TaskDetail>> {
  return run((api) => api.updateTask(id, body));
}

export async function bulkUpdateTasksAction(
  projectId: string,
  body: BulkTaskBody,
): Promise<ActionResult<BulkTasksResponse>> {
  return run((api) => api.bulkUpdateTasks(projectId, body));
}

export async function createTaskAction(
  projectId: string,
  body: CreateTaskBody,
): Promise<ActionResult<TaskDetail>> {
  return run((api) => api.createTask(projectId, body));
}

export async function createSubtaskAction(
  projectId: string,
  parentId: string,
  title: string,
): Promise<ActionResult<TaskDetail>> {
  const body: CreateTaskBody = { title, parentId };
  return run((api) => api.createTask(projectId, body));
}

/** The tasks a task can be placed under: the top-level tasks of its project. */
export async function listParentTasksAction(
  projectId: string,
): Promise<ActionResult<{ id: string; code: string; title: string }[]>> {
  return run(async (api) => {
    const page = await api.listTasks(projectId, { parentId: 'none', limit: 500 });
    return page.items.map(({ id, code, title }) => ({ id, code, title }));
  });
}

export async function deleteTaskAction(
  id: string,
  expectedVersion: number,
): Promise<ActionResult<null>> {
  return run(async (api) => {
    await api.deleteTask(id, expectedVersion);
    return null;
  });
}

export async function addChecklistItemAction(
  taskId: string,
  text: string,
): Promise<ActionResult<ChecklistItem>> {
  return run((api) => api.addChecklistItem(taskId, text));
}

export async function updateChecklistItemAction(
  taskId: string,
  itemId: string,
  body: { text?: string; done?: boolean },
): Promise<ActionResult<ChecklistItem>> {
  return run((api) => api.updateChecklistItem(taskId, itemId, body));
}

export async function deleteChecklistItemAction(
  taskId: string,
  itemId: string,
): Promise<ActionResult<null>> {
  return run(async (api) => {
    await api.deleteChecklistItem(taskId, itemId);
    return null;
  });
}
