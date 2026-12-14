import { z } from 'zod';

/** `POST /legal-holds`: a hold on one project or on one user's data. */
export const placeHoldBody = z.discriminatedUnion('scope', [
  z.object({
    scope: z.literal('project'),
    projectId: z.uuid(),
    reason: z.string().trim().min(1).max(1000),
  }),
  z.object({
    scope: z.literal('user'),
    userId: z.uuid(),
    reason: z.string().trim().min(1).max(1000),
  }),
]);
export type PlaceHoldBody = z.output<typeof placeHoldBody>;

/** `POST /legal-holds/:id/release`. */
export const releaseHoldBody = z
  .object({
    expectedVersion: z.number().int().min(1),
    reason: z.string().trim().min(1).max(1000),
  })
  .strict();
export type ReleaseHoldBody = z.output<typeof releaseHoldBody>;

export const listHoldsQuery = z
  .object({ status: z.enum(['active', 'released', 'all']).default('active') })
  .strict();
export type ListHoldsQuery = z.output<typeof listHoldsQuery>;
