import { z } from 'zod';

const permissionKey = z
  .string()
  .regex(/^[a-z]+(_[a-z]+)*\.[a-z_]+$/)
  .max(64);

/** `POST /support-access/requests` (platform operator). */
export const createSupportRequestBody = z
  .object({
    organizationId: z.uuid(),
    reason: z.string().trim().min(1).max(500),
    scope: z.array(permissionKey).min(1).max(64),
    hours: z.number().int().min(1).max(72),
  })
  .strict();
export type CreateSupportRequestBody = z.output<typeof createSupportRequestBody>;

/** `POST /support-access/grants/:id/approve` (owner): may shorten the time and narrow the scope. */
export const approveSupportRequestBody = z
  .object({
    hours: z.number().int().min(1).max(72).optional(),
    scope: z.array(permissionKey).min(1).max(64).optional(),
  })
  .strict();
export type ApproveSupportRequestBody = z.output<typeof approveSupportRequestBody>;
