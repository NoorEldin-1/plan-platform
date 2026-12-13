import { z } from 'zod';
import { CAMPAIGN_CHANNELS } from '../campaigns/campaigns.schemas.js';
import { CONTENT_STATUSES } from './content.lifecycle.js';

const id = z.guid().transform((s) => s.toLowerCase());
const date = z.iso.date();
const dateTime = z.iso.datetime({ offset: true });

/** Offset pagination of the list endpoints: stable order (newest first, id as tie-break), a total for the pager. */
const paging = {
  page: z.coerce.number().int().min(1).max(100000).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(50),
};
export const pageOffset = (q: { page: number; pageSize: number }): number =>
  (q.page - 1) * q.pageSize;

export const MEDIA_KINDS = ['image', 'video', 'document'] as const;

// ---- media library ---------------------------------------------------------------------------------

export const createAssetBody = z.strictObject({
  brandId: id,
  name: z.string().trim().min(1).max(200),
  kind: z.enum(MEDIA_KINDS),
});
export type CreateAssetBody = z.output<typeof createAssetBody>;

export const updateAssetBody = z.strictObject({
  expectedVersion: z.number().int().min(1),
  name: z.string().trim().min(1).max(200).optional(),
  status: z.enum(['active', 'archived']).optional(),
});
export type UpdateAssetBody = z.output<typeof updateAssetBody>;

export const assetListQuery = z.strictObject({
  brandId: id.optional(),
  kind: z.enum(MEDIA_KINDS).optional(),
  status: z.enum(['active', 'archived', 'all']).default('active'),
  q: z.string().trim().max(120).optional(),
  ...paging,
});
export type AssetListQuery = z.output<typeof assetListQuery>;

// ---- ideas -----------------------------------------------------------------------------------------

export const createIdeaBody = z.strictObject({
  brandId: id,
  campaignId: id.nullish(),
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(4000).nullish(),
  ownerMembershipId: id.optional(),
  targetDate: date.nullish(),
  channels: z.array(z.enum(CAMPAIGN_CHANNELS)).max(9).optional(),
  pillar: z.string().trim().min(1).max(60).nullish(),
});
export type CreateIdeaBody = z.output<typeof createIdeaBody>;

export const updateIdeaBody = z.strictObject({
  expectedVersion: z.number().int().min(1),
  campaignId: id.nullable().optional(),
  title: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().max(4000).nullable().optional(),
  ownerMembershipId: id.optional(),
  targetDate: date.nullable().optional(),
  channels: z.array(z.enum(CAMPAIGN_CHANNELS)).max(9).optional(),
  pillar: z.string().trim().min(1).max(60).nullable().optional(),
  status: z.enum(['open', 'discarded']).optional(),
});
export type UpdateIdeaBody = z.output<typeof updateIdeaBody>;

export const ideaListQuery = z.strictObject({
  brandId: id.optional(),
  status: z.enum(['open', 'converted', 'discarded', 'all']).default('open'),
  q: z.string().trim().max(120).optional(),
  ...paging,
});
export type IdeaListQuery = z.output<typeof ideaListQuery>;

export const convertIdeaBody = z.strictObject({
  title: z.string().trim().min(1).max(200).optional(),
});
export type ConvertIdeaBody = z.output<typeof convertIdeaBody>;

// ---- posts -----------------------------------------------------------------------------------------

const mediaRef = z.strictObject({ assetVersionId: id });
const mediaList = z.array(mediaRef).max(10);

const variantInput = z.strictObject({
  socialAccountId: id,
  /** Omit or null: use the post caption. */
  copy: z.string().max(10000).nullish(),
  /** Omit or null: use the post's common media. An array (even empty) is this channel's own media. */
  media: mediaList.nullish(),
});
export type VariantInput = z.output<typeof variantInput>;

const variants = z
  .array(variantInput)
  .max(20)
  .refine((v) => new Set(v.map((x) => x.socialAccountId)).size === v.length, {
    message: 'Each account can be targeted once',
  });

export const createPostBody = z.strictObject({
  brandId: id,
  campaignId: id.nullish(),
  ideaId: id.nullish(),
  title: z.string().trim().min(1).max(200),
  brief: z.string().max(8000).nullish(),
  caption: z.string().max(10000).optional(),
  ownerMembershipId: id.optional(),
  dueAt: dateTime.nullish(),
  media: mediaList.optional(),
  variants: variants.optional(),
});
export type CreatePostBody = z.output<typeof createPostBody>;

export const updatePostBody = z.strictObject({
  expectedVersion: z.number().int().min(1),
  campaignId: id.nullable().optional(),
  title: z.string().trim().min(1).max(200).optional(),
  brief: z.string().max(8000).nullable().optional(),
  caption: z.string().max(10000).optional(),
  ownerMembershipId: id.optional(),
  dueAt: dateTime.nullable().optional(),
  media: mediaList.optional(),
  variants: variants.optional(),
});
export type UpdatePostBody = z.output<typeof updatePostBody>;

export const postListQuery = z.strictObject({
  brandId: id.optional(),
  campaignId: id.optional(),
  status: z.enum([...CONTENT_STATUSES, 'all']).default('all'),
  q: z.string().trim().max(120).optional(),
  ...paging,
  /** Look posts up by id (comma separated, at most 100): the Studio queue and calendar need titles of known posts. */
  ids: z
    .string()
    .transform((v) => v.split(',').map((s) => s.trim().toLowerCase()))
    .pipe(
      z
        .array(z.guid().transform((s) => s.toLowerCase()))
        .min(1)
        .max(100),
    )
    .optional(),
});
export type PostListQuery = z.output<typeof postListQuery>;

/** What a person may do directly. Review outcomes, scheduling and publishing come from their own engines. */
export const postTransitionBody = z.strictObject({
  to: z.enum(['in_production', 'cancelled']),
  expectedVersion: z.number().int().min(1).optional(),
});
export type PostTransitionBody = z.output<typeof postTransitionBody>;

export const submitPostBody = z.strictObject({
  expectedVersion: z.number().int().min(1).optional(),
  note: z.string().trim().max(1000).optional(),
});
export type SubmitPostBody = z.output<typeof submitPostBody>;
