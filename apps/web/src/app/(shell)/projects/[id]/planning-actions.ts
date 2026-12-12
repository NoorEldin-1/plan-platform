'use server';

import { revalidatePath } from 'next/cache';
import { toActionResult, type ActionResult } from '../../../../lib/api/org';
import type {
  Backlog,
  Budget,
  ChangeRequest,
  ChangeRequestInput,
  CloseTarget,
  MoveInput,
  PlanningTask,
  Risk,
  RiskInput,
  SprintDetail,
} from '../../../../lib/api/planning';
import { getPlanningApi } from '../../../../lib/api/planning.server';

/** Server actions behind sprints, backlog, risks, change requests and budget. The API re-checks every permission. */
const PAGES = ['sprints', 'backlog', 'risks', 'budget'] as const;

/**
 * Runs the call, then drops the cached render of the four planning pages: the action's response then carries the
 * fresh page, so the client's refresh never races a stale one.
 */
async function run<T>(
  fn: (api: Awaited<ReturnType<typeof getPlanningApi>>) => Promise<T>,
): Promise<ActionResult<T>> {
  const res = await toActionResult(async () => fn(await getPlanningApi()));
  if (res.ok) for (const page of PAGES) revalidatePath(`/projects/[id]/${page}`, 'page');
  return res;
}

export async function createSprintAction(
  projectId: string,
  input: { name: string; goal?: string | null; startDate: string; endDate: string },
): Promise<ActionResult<SprintDetail>> {
  return run((a) => a.createSprint(projectId, input));
}
export async function startSprintAction(
  id: string,
  expectedVersion: number,
): Promise<ActionResult<SprintDetail>> {
  return run((a) => a.startSprint(id, expectedVersion));
}
export async function closeSprintAction(
  id: string,
  expectedVersion: number,
  moveTo: CloseTarget,
): Promise<ActionResult<SprintDetail>> {
  return run((a) => a.closeSprint(id, expectedVersion, moveTo));
}
export async function moveTaskAction(
  projectId: string,
  input: MoveInput,
): Promise<ActionResult<{ item: PlanningTask }>> {
  return run((a) => a.moveTask(projectId, input));
}
export async function setStoryPointsAction(
  taskId: string,
  expectedVersion: number,
  storyPoints: number | null,
): Promise<ActionResult<{ id: string; storyPoints: number | null; version: number }>> {
  return run((a) => a.setStoryPoints(taskId, expectedVersion, storyPoints));
}
export async function refreshBacklogAction(projectId: string): Promise<ActionResult<Backlog>> {
  return run((a) => a.getBacklog(projectId));
}

export async function createRiskAction(
  projectId: string,
  input: RiskInput,
): Promise<ActionResult<Risk>> {
  return run((a) => a.createRisk(projectId, input));
}
export async function updateRiskAction(
  id: string,
  expectedVersion: number,
  input: Partial<RiskInput>,
): Promise<ActionResult<Risk>> {
  return run((a) => a.updateRisk(id, expectedVersion, input));
}

export async function createChangeRequestAction(
  projectId: string,
  input: ChangeRequestInput,
): Promise<ActionResult<ChangeRequest>> {
  return run((a) => a.createChangeRequest(projectId, input));
}
export async function updateChangeRequestAction(
  id: string,
  expectedVersion: number,
  input: Partial<ChangeRequestInput>,
): Promise<ActionResult<ChangeRequest>> {
  return run((a) => a.updateChangeRequest(id, expectedVersion, input));
}
export async function submitChangeRequestAction(
  id: string,
  expectedVersion: number,
): Promise<ActionResult<ChangeRequest>> {
  return run((a) => a.submitChangeRequest(id, expectedVersion));
}
export async function withdrawChangeRequestAction(
  id: string,
  expectedVersion: number,
): Promise<ActionResult<ChangeRequest>> {
  return run((a) => a.withdrawChangeRequest(id, expectedVersion));
}

export async function updateBudgetSettingsAction(
  projectId: string,
  input: { expectedVersion?: number; currency?: string; alertThreshold?: string },
): Promise<ActionResult<Budget>> {
  return run((a) => a.updateBudgetSettings(projectId, input));
}
export async function createBudgetLineAction(
  projectId: string,
  input: { name: string; planned: string },
): Promise<ActionResult<Budget>> {
  return run((a) => a.createBudgetLine(projectId, input));
}
export async function updateBudgetLineAction(
  id: string,
  expectedVersion: number,
  input: { name?: string; planned?: string },
): Promise<ActionResult<Budget>> {
  return run((a) => a.updateBudgetLine(id, expectedVersion, input));
}
export async function deleteBudgetLineAction(id: string): Promise<ActionResult<Budget>> {
  return run((a) => a.deleteBudgetLine(id));
}
export async function logExpenseAction(
  lineId: string,
  input: { amount: string; note?: string | null; incurredOn?: string },
): Promise<ActionResult<Budget>> {
  return run((a) => a.logExpense(lineId, input));
}
