import { z } from 'zod';

const id = z.guid().transform((s) => s.toLowerCase());

/** Region/City style ids (`Europe/Cairo`, `America/Argentina/Buenos_Aires`, `Etc/GMT+3`) or `UTC`. */
const ZONE_SHAPE = /^(utc|[a-z_]+(\/[a-z0-9_+-]+)+)$/i;

/**
 * The canonical IANA id for `tz` (fixes the casing, resolves aliases), or null when it is not a real zone id.
 * Offsets (`+05:00`) and abbreviations (`EST`, `CET`) are rejected: scheduling needs true zones with DST rules.
 */
export function normalizeTimeZone(tz: string): string | null {
  if (!ZONE_SHAPE.test(tz)) return null;
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: tz }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

export const isValidTimeZone = (tz: string): boolean => normalizeTimeZone(tz) !== null;

const timezone = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine(isValidTimeZone, { message: 'Use an IANA time zone such as Africa/Cairo' })
  .transform((tz) => normalizeTimeZone(tz) as string);

export const createBrandBody = z.strictObject({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(2000).nullish(),
  timezone,
});
export type CreateBrandBody = z.output<typeof createBrandBody>;

export const updateBrandBody = z.strictObject({
  expectedVersion: z.number().int().min(1),
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().trim().max(2000).nullable().optional(),
  timezone: timezone.optional(),
  status: z.enum(['active', 'archived']).optional(),
});
export type UpdateBrandBody = z.output<typeof updateBrandBody>;

export const brandListQuery = z.strictObject({
  status: z.enum(['active', 'archived', 'all']).default('active'),
  q: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(24),
  cursor: z.string().max(500).optional(),
});
export type BrandListQuery = z.output<typeof brandListQuery>;

export const addBrandMemberBody = z.strictObject({ membershipId: id });
export type AddBrandMemberBody = z.output<typeof addBrandMemberBody>;

export const assignAccountBody = z.strictObject({ socialAccountId: id });
export type AssignAccountBody = z.output<typeof assignAccountBody>;
