'use server';

import { revalidatePath } from 'next/cache';
import { toActionResult, type ActionResult } from '../../../../../lib/api/org';
import type { ProjectDeliverable } from '../../../../../lib/api/projects';
import { getProjectsApi } from '../../../../../lib/api/projects.server';

/** Adds a deliverable to the project (the API checks `project.update`); Files and Client access then list it. */
export async function createDeliverableAction(
  projectId: string,
  input: { name: string; required: boolean },
): Promise<ActionResult<ProjectDeliverable>> {
  const res = await toActionResult(async () =>
    (await getProjectsApi()).createDeliverable(projectId, input),
  );
  if (res.ok) {
    revalidatePath('/projects/[id]/files', 'page');
    revalidatePath('/projects/[id]/client-access', 'page');
  }
  return res;
}
