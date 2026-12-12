'use server';

import { toActionResult, type ActionResult } from '../../../../../lib/api/org';
import type { TimelineDependency } from '../../../../../lib/api/dependencies';
import { getDependenciesApi } from '../../../../../lib/api/dependencies.server';

/** Server actions behind the timeline: run with the session's token; the API re-checks every permission. */
export async function addDependencyAction(
  successorId: string,
  predecessorId: string,
): Promise<ActionResult<TimelineDependency>> {
  return toActionResult(async () =>
    (await getDependenciesApi()).addDependency(successorId, predecessorId),
  );
}

export async function removeDependencyAction(
  successorId: string,
  dependencyId: string,
): Promise<ActionResult<null>> {
  return toActionResult(async () => {
    await (await getDependenciesApi()).removeDependency(successorId, dependencyId);
    return null;
  });
}
