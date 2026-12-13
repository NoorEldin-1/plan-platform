'use server';

import { toActionResult, type ActionResult } from '../../../lib/api/org';
import type {
  PublishingJob,
  PublishingJobDetail,
  PublishingSchedule,
  RescheduleInput,
  ResolveInput,
  ScheduleInput,
} from '../../../lib/api/publishing';
import { getPublishingApi } from '../../../lib/api/publishing.server';

/** Server actions behind the Studio calendar and queue (the API re-checks every permission). */
const run = <T>(
  fn: (api: Awaited<ReturnType<typeof getPublishingApi>>) => Promise<T>,
): Promise<ActionResult<T>> => toActionResult(async () => fn(await getPublishingApi()));

export async function createScheduleAction(
  postId: string,
  input: ScheduleInput,
): Promise<ActionResult<unknown>> {
  return run((api) => api.createSchedule(postId, input));
}
/** Accounts that already published a post (any revision): the schedule dialog leaves them out by default. */
export async function publishedAccountsAction(postId: string): Promise<ActionResult<string[]>> {
  return run(async (api) => {
    const jobs = await api.listJobs({ postId, status: 'published', limit: 200 });
    return [...new Set(jobs.items.map((j) => j.socialAccountId))];
  });
}
export async function rescheduleAction(
  scheduleId: string,
  expectedVersion: number,
  input: RescheduleInput,
): Promise<ActionResult<PublishingSchedule>> {
  return run((api) => api.reschedule(scheduleId, expectedVersion, input));
}
export async function cancelScheduleAction(
  scheduleId: string,
  expectedVersion: number,
): Promise<ActionResult<PublishingSchedule>> {
  return run((api) => api.cancelSchedule(scheduleId, expectedVersion));
}
export async function retryJobAction(
  id: string,
  expectedVersion: number,
): Promise<ActionResult<PublishingJob>> {
  return run((api) => api.retryJob(id, expectedVersion));
}
export async function lookupJobAction(
  id: string,
  expectedVersion: number,
): Promise<ActionResult<PublishingJob>> {
  return run((api) => api.lookupJob(id, expectedVersion));
}
export async function cancelJobAction(
  id: string,
  expectedVersion: number,
): Promise<ActionResult<PublishingJob>> {
  return run((api) => api.cancelJob(id, expectedVersion));
}
export async function resolveJobAction(
  id: string,
  expectedVersion: number,
  input: ResolveInput,
): Promise<ActionResult<PublishingJob>> {
  return run((api) => api.resolveJob(id, expectedVersion, input));
}
export async function getJobAction(id: string): Promise<ActionResult<PublishingJobDetail>> {
  return run((api) => api.getJob(id));
}
