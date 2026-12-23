import { FEATURE_FLAG_KEYS } from '@plan/types';
import { z } from 'zod';

/** Update of the tenant settings (task 4.6a). Every field is optional; at least one must be present. */
export const updateTenantSettingsBody = z
  .strictObject({
    expectedVersion: z.number().int().min(0).optional(),
    supportEmail: z.union([z.email().max(254), z.null()]).optional(),
    notificationDigestHour: z.number().int().min(0).max(23).optional(),
    allowGuestInvites: z.boolean().optional(),
    /** Chat messages older than this many days are deleted; null keeps them. */
    chatRetentionDays: z.number().int().min(30).max(3650).nullable().optional(),
  })
  .refine(
    (v) =>
      v.supportEmail !== undefined ||
      v.notificationDigestHour !== undefined ||
      v.allowGuestInvites !== undefined ||
      v.chatRetentionDays !== undefined,
    'at least one setting must change',
  );
export type UpdateTenantSettingsBody = z.output<typeof updateTenantSettingsBody>;

/** Sets overrides (`true`/`false`) or clears them back to the platform default (`null`). */
const flagValue = z.union([z.boolean(), z.null()]).optional();
export const updateFeatureFlagsBody = z.strictObject({
  flags: z
    .strictObject(
      Object.fromEntries(FEATURE_FLAG_KEYS.map((k) => [k, flagValue])) as Record<
        (typeof FEATURE_FLAG_KEYS)[number],
        typeof flagValue
      >,
    )
    .refine((f) => Object.values(f).some((v) => v !== undefined), 'at least one flag must change'),
});
export type UpdateFeatureFlagsBody = z.output<typeof updateFeatureFlagsBody>;
