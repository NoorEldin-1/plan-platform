import { z } from 'zod';
import { CHANNEL_STATES, PLAN_CHANNELS, PLAN_STATUSES, PLAN_TYPES } from './vocab.js';

/** Drops what PostgreSQL cannot store (NUL, half of an emoji): cells pasted from other programs contain both. */
const text = () => z.string().overwrite((s) => s.replace(/\0|\p{Surrogate}/gu, ''));
const id = z.guid().transform((s) => s.toLowerCase());
const link = z.url({ protocol: /^https?$/ }).max(2000);
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const count = z.number().int().min(0).max(2_000_000_000);
export const IMPORT_MAX_ROWS = 1000;
export const IMPORT_CHUNK_ROWS = 100;
export const IMPORT_CHUNK_BYTES = 80_000;

export const planChannelInput = z.strictObject({
  channel: z.enum(PLAN_CHANNELS),
  caption: text().max(10_000).nullish(),
  state: z.enum(CHANNEL_STATES).optional(),
  url: link.nullish(),
  error: text().trim().max(500).nullish(),
  views: count.nullish(),
  engagement: count.nullish(),
});
const channels = z
  .array(planChannelInput)
  .max(PLAN_CHANNELS.length)
  .refine((v) => new Set(v.map((c) => c.channel)).size === v.length, {
    message: 'Each platform once',
  });

const fields = {
  projectId: id.nullable(),
  product: text().trim().min(1).max(120).nullable(),
  plannedDate: z.iso.date(),
  plannedTime: time.nullable(),
  type: z.enum(PLAN_TYPES),
  heading: text().trim().max(300),
  caption: text().max(10_000),
  hashtags: text().trim().max(2_000),
  imageBrief: text().trim().max(4_000),
  designUrl: link.nullable(),
  notes: text().trim().max(4_000),
  ownerMembershipId: id.nullable(),
};
export const createPlanPostBody = z.strictObject({
  projectId: fields.projectId.optional(),
  product: fields.product.optional(),
  plannedDate: fields.plannedDate,
  plannedTime: fields.plannedTime.optional(),
  type: fields.type.default('image'),
  heading: fields.heading.default(''),
  caption: fields.caption.default(''),
  hashtags: fields.hashtags.default(''),
  imageBrief: fields.imageBrief.default(''),
  designUrl: fields.designUrl.optional(),
  notes: fields.notes.default(''),
  ownerMembershipId: fields.ownerMembershipId.optional(),
  status: z.enum(PLAN_STATUSES).default('idea'),
  channels: channels.default([]),
});
export type CreatePlanPostBody = z.output<typeof createPlanPostBody>;

/** `channels` replaces the whole set. `status` and `channels[].state` in one call: the platform marks win. */
export const updatePlanPostBody = z.strictObject({
  expectedVersion: z.number().int().min(1),
  ...z.object(fields).partial().shape,
  status: z.enum(PLAN_STATUSES).optional(),
  rating: z.number().int().min(1).max(5).nullable().optional(),
  channels: channels.optional(),
});
export type UpdatePlanPostBody = z.output<typeof updatePlanPostBody>;
export const planVersionBody = z.strictObject({ expectedVersion: z.number().int().min(1) });
export type PlanVersionBody = z.output<typeof planVersionBody>;

export const planPostQuery = z.strictObject({
  month: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])$/)
    .optional(),
  /** `all`, `company`, or a project id. */
  scope: z.union([z.enum(['all', 'company']), id]).default('all'),
  status: z.enum(PLAN_STATUSES).optional(),
  channel: z.enum(PLAN_CHANNELS).optional(),
  type: z.enum(PLAN_TYPES).optional(),
  late: z.enum(['true']).optional(),
  q: z.string().trim().max(120).optional(),
  sort: z.enum(['date', 'rating', 'views']).default('date'),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(100),
});
export type PlanPostQuery = z.output<typeof planPostQuery>;

export const planIdeaQuery = z.strictObject({
  status: z.enum(['open', 'converted', 'archived']).default('open'),
  q: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(100),
});
export type PlanIdeaQuery = z.output<typeof planIdeaQuery>;

export const createPlanIdeaBody = z.strictObject({
  title: text().trim().min(1).max(300),
  details: text().trim().max(4_000).default(''),
  channels: z.array(z.enum(PLAN_CHANNELS)).max(PLAN_CHANNELS.length).default([]),
  projectId: id.nullish(),
  product: text().trim().min(1).max(120).nullish(),
});
export type CreatePlanIdeaBody = z.output<typeof createPlanIdeaBody>;
export const updatePlanIdeaBody = z.strictObject({
  expectedVersion: z.number().int().min(1),
  title: text().trim().min(1).max(300).optional(),
  details: text().trim().max(4_000).optional(),
  channels: z.array(z.enum(PLAN_CHANNELS)).max(PLAN_CHANNELS.length).optional(),
  projectId: id.nullable().optional(),
  product: text().trim().min(1).max(120).nullable().optional(),
});
export type UpdatePlanIdeaBody = z.output<typeof updatePlanIdeaBody>;
export const convertPlanIdeaBody = z.strictObject({
  expectedVersion: z.number().int().min(1),
  plannedDate: z.iso.date(),
  plannedTime: time.nullish(),
});
export type ConvertPlanIdeaBody = z.output<typeof convertPlanIdeaBody>;

/** One spreadsheet row after mapping: only the cells that held something readable. */
export const planImportRowData = z.strictObject({
  ...z.object(fields).partial().shape,
  status: z.enum(PLAN_STATUSES).optional(),
  rating: z.number().int().min(1).max(5).optional(),
  channels: channels.optional(),
});
export type PlanImportRowData = z.output<typeof planImportRowData>;

export const planImportMappingQuery = z.strictObject({ signature: z.string().min(1).max(4_000) });
export type PlanImportMappingQuery = z.output<typeof planImportMappingQuery>;

export const createPlanImportBody = z.strictObject({
  fileName: text().trim().min(1).max(255),
  sheetName: text().trim().max(255).default(''),
  headerSignature: text().max(4_000),
  mapping: z.record(z.string().max(300), z.unknown()),
});
export type CreatePlanImportBody = z.output<typeof createPlanImportBody>;
/** A staged row: `data` is deliberately loose here; each row is validated on its own and reported, never a 400 for all. */
export const stagePlanRowsBody = z.strictObject({
  rows: z
    .array(
      z.strictObject({
        rowNo: z.number().int().min(1).max(1_048_576),
        postId: id.nullish(),
        data: z.record(z.string(), z.unknown()),
      }),
    )
    .min(1)
    .max(IMPORT_CHUNK_ROWS),
});
export type StagePlanRowsBody = z.output<typeof stagePlanRowsBody>;
export const commitPlanImportBody = z.strictObject({
  decisions: z
    .array(
      z.strictObject({
        rowNo: z.number().int().min(1),
        action: z.enum(['insert', 'update', 'skip']),
      }),
    )
    .max(IMPORT_MAX_ROWS),
});
export type CommitPlanImportBody = z.output<typeof commitPlanImportBody>;
