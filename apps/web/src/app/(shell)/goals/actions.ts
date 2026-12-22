'use server';

import { toActionResult, type ActionResult } from '../../../lib/api/org';
import type {
  CheckIn,
  Confidence,
  CreateObjectiveInput,
  KeyResult,
  ObjectiveDetail,
  ObjectiveStatus,
  UpdateKeyResultInput,
  UpdateObjectiveInput,
} from '../../../lib/api/goals';
import { getGoalsApi } from '../../../lib/api/workspace.server';

/** Server actions behind the goals screens: they run with the session's token; the API re-checks everything. */
const run = <T>(
  fn: (api: Awaited<ReturnType<typeof getGoalsApi>>) => Promise<T>,
): Promise<ActionResult<T>> => toActionResult(async () => fn(await getGoalsApi()));

export async function createObjectiveAction(
  input: CreateObjectiveInput,
): Promise<ActionResult<ObjectiveDetail>> {
  return run((api) => api.create(input));
}

export async function setObjectiveStatusAction(
  id: string,
  expectedVersion: number,
  status: ObjectiveStatus,
): Promise<ActionResult<ObjectiveDetail>> {
  return run((api) => api.update(id, { expectedVersion, status }));
}

export async function updateObjectiveAction(
  id: string,
  input: UpdateObjectiveInput,
): Promise<ActionResult<ObjectiveDetail>> {
  return run((api) => api.update(id, input));
}

export async function updateKeyResultAction(
  id: string,
  input: UpdateKeyResultInput,
): Promise<ActionResult<KeyResult>> {
  return run((api) => api.updateKeyResult(id, input));
}

export async function addKeyResultAction(
  objectiveId: string,
  input: { title: string; unit: string; startValue: number; targetValue: number },
): Promise<ActionResult<KeyResult>> {
  return run((api) => api.addKeyResult(objectiveId, input));
}

export async function checkInAction(
  keyResultId: string,
  input: { value: number; confidence: Confidence; note?: string | null },
): Promise<ActionResult<{ checkIn: CheckIn; keyResult: KeyResult }>> {
  return run((api) => api.checkIn(keyResultId, input));
}

export async function listCheckInsAction(
  keyResultId: string,
): Promise<ActionResult<{ items: CheckIn[] }>> {
  return run((api) => api.listCheckIns(keyResultId));
}
