'use server';

import { toActionResult, type ActionResult } from '../../../../lib/api/org';
import type { ProjectHealth, ProjectHealthValue } from '../../../../lib/api/project-health';
import { getProjectHealthApi } from '../../../../lib/api/project-health.server';

/** Server actions behind the project health override. The API re-checks every permission. */
async function run<T>(
  fn: (api: Awaited<ReturnType<typeof getProjectHealthApi>>) => Promise<T>,
): Promise<ActionResult<T>> {
  return toActionResult(async () => fn(await getProjectHealthApi()));
}

export async function setProjectHealthOverrideAction(
  projectId: string,
  body: { value: ProjectHealthValue; reason: string; expectedVersion: number },
): Promise<ActionResult<ProjectHealth>> {
  return run((a) => a.setOverride(projectId, body));
}

export async function resetProjectHealthOverrideAction(
  projectId: string,
  expectedVersion: number,
): Promise<ActionResult<ProjectHealth>> {
  return run((a) => a.resetOverride(projectId, expectedVersion));
}
