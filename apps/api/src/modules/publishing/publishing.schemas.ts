import { z } from 'zod';
import { JOB_STATUSES, PROVIDER_IDS } from '@plan/social-connectors';
import { normalizeTimeZone } from '../brands/brands.schemas.js';

const id = z.guid().transform((s) => s.toLowerCase());

const timeZone = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine((tz) => normalizeTimeZone(tz) !== null, {
    message: 'Use an IANA time zone such as Africa/Cairo',
  })
  .transform((tz) => normalizeTimeZone(tz) as string);

/** A wall time in the chosen zone, minute precision. */
const localTime = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, 'Use YYYY-MM-DDTHH:mm (local wall time)');

/** Which occurrence of an ambiguous wall time (daylight saving ends) is meant. */
const disambiguation = z.enum(['earlier', 'later']);

export const createScheduleBody = z.strictObject({
  /** The exact approved version the publisher confirms. */
  versionId: id,
  expectedRevision: z.number().int().min(1),
  localTime,
  /** Defaults to the brand's time zone. */
  timeZone: timeZone.optional(),
  disambiguation: disambiguation.optional(),
  /** Target accounts (default: every target channel of the approved version). */
  accountIds: z.array(id).min(1).max(20).optional(),
  /**
   * Explicit confirmation to publish again to accounts that already published this post (at any revision). Without it
   * the default targets leave those accounts out and naming one of them is refused (duplicate prevention).
   */
  republish: z.boolean().optional(),
});
export type CreateScheduleBody = z.output<typeof createScheduleBody>;

export const rescheduleBody = z.strictObject({
  expectedVersion: z.number().int().min(1),
  localTime,
  timeZone: timeZone.optional(),
  disambiguation: disambiguation.optional(),
});
export type RescheduleBody = z.output<typeof rescheduleBody>;

export const cancelBody = z.strictObject({
  expectedVersion: z.number().int().min(1),
  reason: z.string().trim().max(500).optional(),
});
export type CancelBody = z.output<typeof cancelBody>;

export const jobActionBody = z.strictObject({
  expectedVersion: z.number().int().min(1),
});
export type JobActionBody = z.output<typeof jobActionBody>;

export const resolveJobBody = z.discriminatedUnion('outcome', [
  z.strictObject({
    expectedVersion: z.number().int().min(1),
    outcome: z.literal('published'),
    /** The provider's id of the post, as the person verified it. */
    providerPostId: z.string().trim().min(1).max(200),
    url: z
      .url({ protocol: /^https?$/ })
      .max(2000)
      .optional(),
    note: z.string().trim().max(500).optional(),
  }),
  z.strictObject({
    expectedVersion: z.number().int().min(1),
    outcome: z.literal('not_published'),
    note: z.string().trim().max(500).optional(),
  }),
]);
export type ResolveJobBody = z.output<typeof resolveJobBody>;

export const jobListQuery = z.strictObject({
  status: z.enum(JOB_STATUSES).optional(),
  /** Shorthand for the queue's attention list: failed + reconciliation_required. */
  attention: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .optional(),
  postId: id.optional(),
  brandId: id.optional(),
  accountId: id.optional(),
  scheduleId: id.optional(),
  /** `updated` (default) lists the most recently changed first; `run_at` lists the soonest run time first. */
  order: z.enum(['updated', 'run_at']).default('updated'),
  /** Only jobs whose run time is at or after this instant (the upcoming list). */
  runFrom: z.iso.datetime({ offset: true }).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});
export type JobListQuery = z.output<typeof jobListQuery>;

export const scheduleListQuery = z
  .strictObject({
    postId: id.optional(),
    brandId: id.optional(),
    status: z.enum(['active', 'cancelled', 'invalidated']).optional(),
    /** UTC window on scheduled_at (calendar). */
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
    limit: z.coerce.number().int().min(1).max(500).default(200),
  })
  .refine((q) => !q.from || !q.to || new Date(q.from) < new Date(q.to), {
    message: 'from must be before to',
    path: ['to'],
  });
export type ScheduleListQuery = z.output<typeof scheduleListQuery>;

export const ANALYTICS_GROUPS = ['content', 'platform', 'brand', 'campaign', 'account'] as const;
/**
 * Results grouped (spec "Measure": by content item, platform, brand and campaign; plus by account). Aggregated in
 * SQL over every published and failed job, then paged by group, so there is no silent cap.
 */
export const analyticsQuery = z.strictObject({
  groupBy: z.enum(ANALYTICS_GROUPS).default('platform'),
  brandId: id.optional(),
  provider: z.enum(PROVIDER_IDS).optional(),
  campaignId: id.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});
export type AnalyticsQuery = z.output<typeof analyticsQuery>;
