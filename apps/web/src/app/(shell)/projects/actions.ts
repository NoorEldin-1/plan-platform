'use server';

import { toActionResult, type ActionResult } from '../../../lib/api/org';
import type {
  CreateProjectBody,
  ProjectDeliverable,
  ProjectDetail,
  ProjectMember,
  ProjectMemberRole,
  ProjectMilestone,
  ProjectStatus,
  UpdateProjectBody,
} from '../../../lib/api/projects';
import { getProjectsApi } from '../../../lib/api/projects.server';

/** Server actions behind the project screens: run with the session's token, and the API re-checks every permission. */
const run = <T>(
  fn: (api: Awaited<ReturnType<typeof getProjectsApi>>) => Promise<T>,
): Promise<ActionResult<T>> => toActionResult(async () => fn(await getProjectsApi()));

export async function createProjectAction(
  input: CreateProjectBody,
): Promise<ActionResult<ProjectDetail>> {
  return run((api) => api.createProject(input));
}

export async function transitionProjectAction(
  id: string,
  input: { to: ProjectStatus; expectedVersion?: number },
): Promise<ActionResult<ProjectDetail>> {
  return run((api) => api.transitionProject(id, input));
}

export async function setMilestoneStatusAction(
  projectId: string,
  milestoneId: string,
  status: 'open' | 'achieved',
): Promise<ActionResult<ProjectMilestone>> {
  return run((api) => api.updateMilestone(projectId, milestoneId, { status }));
}

export async function setDeliverableStatusAction(
  projectId: string,
  deliverableId: string,
  status: 'pending' | 'done',
): Promise<ActionResult<ProjectDeliverable>> {
  return run((api) => api.updateDeliverable(projectId, deliverableId, { status }));
}

export async function addProjectMemberAction(
  projectId: string,
  input: { membershipId: string; role: ProjectMemberRole },
): Promise<ActionResult<ProjectMember>> {
  return run((api) => api.addMember(projectId, input));
}

export async function removeProjectMemberAction(
  projectId: string,
  membershipId: string,
): Promise<ActionResult<void>> {
  return run((api) => api.removeMember(projectId, membershipId));
}

export async function updateProjectAction(
  id: string,
  input: UpdateProjectBody,
): Promise<ActionResult<ProjectDetail>> {
  return run((api) => api.updateProject(id, input));
}
