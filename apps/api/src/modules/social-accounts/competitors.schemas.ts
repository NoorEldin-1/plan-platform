import { PROVIDER_IDS, normalizeCompetitorHandle } from '@plan/social-connectors';
import { z } from 'zod';

/** `POST /studio/competitors`. The handle is normalized (no `@`, lower case) and validated against the handle shape. */
export const createCompetitorBody = z
  .object({
    brandId: z.uuid(),
    provider: z.enum(PROVIDER_IDS),
    handle: z
      .string()
      .trim()
      .max(100)
      .transform((v, ctx) => {
        const h = normalizeCompetitorHandle(v);
        if (!h) ctx.addIssue({ code: 'custom', message: 'Not a valid handle' });
        return h ?? '';
      }),
    displayName: z.string().trim().min(1).max(200).optional(),
  })
  .strict();
export type CreateCompetitorBody = z.output<typeof createCompetitorBody>;

export const listCompetitorsQuery = z
  .object({
    brandId: z.uuid().optional(),
    status: z.enum(['active', 'archived']).default('active'),
  })
  .strict();
export type ListCompetitorsQuery = z.output<typeof listCompetitorsQuery>;

export const archiveCompetitorBody = z
  .object({ expectedVersion: z.number().int().min(1) })
  .strict();
export type ArchiveCompetitorBody = z.output<typeof archiveCompetitorBody>;
