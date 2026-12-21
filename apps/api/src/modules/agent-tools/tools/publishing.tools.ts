import { z } from 'zod';
import {
  analyticsQuery,
  cancelBody,
  createScheduleBody,
  jobActionBody,
  jobListQuery,
  rescheduleBody,
  resolveJobBody,
  scheduleListQuery,
} from '../../publishing/publishing.schemas.js';
import { PublishingService } from '../../publishing/publishing.service.js';
import { idParam, routeInput, splitArgs, svc, tool } from '../tool-input.js';
import type { ToolDef } from '../tool.types.js';

const scheduleId = idParam('Schedule id (use list_publishing_schedules to find it)');
const jobId = idParam('Publishing job id (use list_publishing_jobs to find it)');

// `attention` stays the raw "true"/"false" string in the flat input; the route's schema turns it into a boolean.
const jobListInput = z.object({
  ...jobListQuery.shape,
  attention: z
    .enum(['true', 'false'])
    .optional()
    .describe('"true": only failed jobs and jobs needing reconciliation'),
});
// The route body is a union on `outcome`; the flat input lists every field and the route's schema re-checks it.
const resolveJobInput = z.object({
  expectedVersion: z.number().int().min(1),
  outcome: z.enum(['published', 'not_published']),
  providerPostId: z
    .string()
    .optional()
    .describe('Required when outcome is "published": the provider post id you verified'),
  url: z.string().optional().describe('Link to the published post (http/https)'),
  note: z.string().optional(),
});

/** Publishing: schedules, the per-account job queue, recovery actions and results. */
export const PUBLISHING_TOOLS: readonly ToolDef[] = [
  tool({
    name: 'schedule_post',
    module: 'publishing',
    kind: 'write',
    sensitive: true,
    permission: 'social.schedule',
    route: 'POST /publishing/posts/:postId/schedules',
    description:
      'Schedule an approved post version to publish. localTime is YYYY-MM-DDTHH:mm in the brand time zone; versionId and expectedRevision come from get_post.',
    input: routeInput({ postId: idParam('Post id (use list_posts)') }, createScheduleBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['postId'], createScheduleBody);
      return svc(PublishingService).schedule(actor, params.postId!, rest);
    },
  }),
  tool({
    name: 'list_publishing_schedules',
    module: 'publishing',
    kind: 'read',
    sensitive: false,
    permission: 'social.read',
    route: 'GET /publishing/schedules',
    description:
      'List publishing schedules (the calendar), filtered by post, brand, status or a from/to ISO date-time window.',
    input: routeInput({}, scheduleListQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], scheduleListQuery);
      return svc(PublishingService).listSchedules(actor, rest);
    },
  }),
  tool({
    name: 'get_publishing_schedule',
    module: 'publishing',
    kind: 'read',
    sensitive: false,
    permission: 'social.read',
    route: 'GET /publishing/schedules/:id',
    description: 'Read one publishing schedule with its per-account jobs and version.',
    input: routeInput({ id: scheduleId }),
    run: (actor, args) => svc(PublishingService).getSchedule(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'cancel_publishing_schedule',
    module: 'publishing',
    kind: 'write',
    sensitive: true,
    permission: 'social.schedule',
    route: 'POST /publishing/schedules/:id/cancel',
    description:
      'Cancel a publishing schedule so its posts are not sent. Pass expectedVersion from get_publishing_schedule; reason optional.',
    input: routeInput({ id: scheduleId }, cancelBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], cancelBody);
      return svc(PublishingService).cancelSchedule(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'reschedule_publishing_schedule',
    module: 'publishing',
    kind: 'write',
    sensitive: true,
    permission: 'social.schedule',
    route: 'POST /publishing/schedules/:id/reschedule',
    description:
      'Move a publishing schedule to a new local time (YYYY-MM-DDTHH:mm). Pass expectedVersion from get_publishing_schedule.',
    input: routeInput({ id: scheduleId }, rescheduleBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], rescheduleBody);
      return svc(PublishingService).reschedule(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'get_publishing_analytics',
    module: 'publishing',
    kind: 'read',
    sensitive: false,
    permission: 'social.read',
    route: 'GET /publishing/analytics',
    description:
      'Publishing results grouped by content, platform, brand, campaign or account, optionally filtered, with paging.',
    input: routeInput({}, analyticsQuery),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], analyticsQuery);
      return svc(PublishingService).analytics(actor, rest);
    },
  }),
  tool({
    name: 'list_publishing_jobs',
    module: 'publishing',
    kind: 'read',
    sensitive: false,
    permission: 'social.read',
    route: 'GET /publishing/jobs',
    description:
      'List the publishing queue (one job per account and schedule), filtered by status, post, brand, account or schedule.',
    input: routeInput({}, jobListInput),
    run: (actor, args) => {
      const { rest } = splitArgs(args, [], jobListQuery);
      return svc(PublishingService).listJobs(actor, rest);
    },
  }),
  tool({
    name: 'get_publishing_job',
    module: 'publishing',
    kind: 'read',
    sensitive: false,
    permission: 'social.read',
    route: 'GET /publishing/jobs/:id',
    description:
      'Read one publishing job with its full attempt history (provider outcomes, retries, resolutions).',
    input: routeInput({ id: jobId }),
    run: (actor, args) => svc(PublishingService).getJob(actor, args.id.toLowerCase()),
  }),
  tool({
    name: 'cancel_publishing_job',
    module: 'publishing',
    kind: 'write',
    sensitive: true,
    permission: 'social.schedule',
    route: 'POST /publishing/jobs/:id/cancel',
    description:
      'Cancel one pending publishing job (one account of a schedule). Pass expectedVersion from get_publishing_job.',
    input: routeInput({ id: jobId }, jobActionBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], jobActionBody);
      return svc(PublishingService).cancelJob(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'retry_publishing_job',
    module: 'publishing',
    kind: 'write',
    sensitive: true,
    permission: 'social.publish',
    route: 'POST /publishing/jobs/:id/retry',
    description:
      'Retry a failed publishing job now (it publishes to the social account). Pass expectedVersion from get_publishing_job.',
    input: routeInput({ id: jobId }, jobActionBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], jobActionBody);
      return svc(PublishingService).retry(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'lookup_publishing_job',
    module: 'publishing',
    kind: 'write',
    sensitive: true,
    permission: 'social.publish',
    route: 'POST /publishing/jobs/:id/lookup',
    description:
      'Ask the provider whether an uncertain job was actually published, and record the answer. Pass expectedVersion.',
    input: routeInput({ id: jobId }, jobActionBody),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], jobActionBody);
      return svc(PublishingService).lookup(actor, params.id!, rest);
    },
  }),
  tool({
    name: 'resolve_publishing_job',
    module: 'publishing',
    kind: 'write',
    sensitive: true,
    permission: 'social.publish',
    route: 'POST /publishing/jobs/:id/resolve',
    description:
      'Record by hand whether a job needing reconciliation was published (outcome "published" with providerPostId) or not.',
    input: routeInput({ id: jobId }, resolveJobInput),
    run: (actor, args) => {
      const { params, rest } = splitArgs(args, ['id'], resolveJobBody);
      return svc(PublishingService).resolve(actor, params.id!, rest);
    },
  }),
];
