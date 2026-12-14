'use server';

import { toActionResult, type ActionResult } from '../../../lib/api/org';
import type { Blocker, FlagBlockerInput } from '../../../lib/api/blockers';
import { getBlockersApi } from '../../../lib/api/blockers.server';
import { getProjectsApi } from '../../../lib/api/projects.server';

export interface BlockerPerson {
  membershipId: string;
  displayName: string;
}

/** Server actions behind "Flag a blocker": they run with the session's token; the API re-checks everything. */
export async function flagBlockerAction(
  taskId: string,
  input: FlagBlockerInput,
): Promise<ActionResult<Blocker>> {
  return toActionResult(async () => (await getBlockersApi()).flag(taskId, input));
}

/** The people of a task's project who can be named as the one to unblock it (members and the owner). */
export async function blockerPeopleAction(
  projectId: string,
): Promise<ActionResult<BlockerPerson[]>> {
  return toActionResult(async () => {
    const project = await (await getProjectsApi()).getProject(projectId);
    return project.members.map((m) => ({
      membershipId: m.membershipId,
      displayName: m.displayName,
    }));
  });
}
