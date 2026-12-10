import { z } from 'zod';
import { MAX_TTL_DAYS, MIN_TTL_DAYS, normalizeEmail } from './invitation-token.js';
import { validationFailed } from './invitations.errors.js';

export const createInvitationSchema = z
  .object({
    email: z
      .string()
      .max(254)
      .transform(normalizeEmail)
      .pipe(
        z
          .string()
          .regex(
            /^[^\s@<>"',;:\\]+@[^\s@<>"',;:\\]+\.[^\s@<>"',;:\\]+$/,
            'Enter a valid e-mail address',
          ),
      ),
    roleId: z.string().uuid(),
    /**
     * Where the role is granted when the invitation is accepted. Default: the whole organization.
     * (Project and resource scopes arrive with the Phase 2 tables.)
     */
    scope: z
      .object({
        type: z.enum(['organization', 'workspace', 'department']),
        id: z.string().uuid().optional(),
      })
      .strict()
      .superRefine((scope, ctx) => {
        if (scope.type === 'organization' && scope.id !== undefined) {
          ctx.addIssue({
            code: 'custom',
            path: ['id'],
            message: 'An organization scope has no id',
          });
        }
        if (scope.type !== 'organization' && scope.id === undefined) {
          ctx.addIssue({
            code: 'custom',
            path: ['id'],
            message: `A ${scope.type} scope needs an id`,
          });
        }
      })
      .optional(),
    /** Language of the invitation e-mail; defaults to the organization's default locale. */
    locale: z.enum(['en', 'ar']).optional(),
    expiresInDays: z.number().int().min(MIN_TTL_DAYS).max(MAX_TTL_DAYS).optional(),
  })
  .strict();
export type CreateInvitationInput = z.output<typeof createInvitationSchema>;

export const listInvitationsSchema = z.object({
  status: z.enum(['pending', 'accepted', 'revoked', 'expired', 'all']).default('all'),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(100_000).default(0),
});
export type ListInvitationsInput = z.output<typeof listInvitationsSchema>;

/** 422 with per-field messages (same envelope as the rest of the API). */
export function parseWith<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value ?? {});
  if (result.success) return result.data;
  const fields: Record<string, string[]> = {};
  for (const issue of result.error.issues) {
    const key = issue.path.join('.') || '_';
    (fields[key] ??= []).push(issue.message);
  }
  throw validationFailed(fields);
}
