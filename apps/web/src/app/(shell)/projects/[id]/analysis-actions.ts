'use server';

import { toActionResult, type ActionResult } from '../../../../lib/api/org';
import type { ProjectAnalysis } from '../../../../lib/api/project-analysis';
import { analyzeProjectOnServer } from '../../../../lib/api/project-analysis.server';

/** The project analysis (read only). The API decides what the caller may read. */
export async function analyzeProjectAction(
  projectId: string,
  locale: 'en' | 'ar',
): Promise<ActionResult<ProjectAnalysis>> {
  return toActionResult(() => analyzeProjectOnServer(projectId, locale));
}
