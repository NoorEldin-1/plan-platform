import { z } from 'zod';
import { PROVIDER_IDS } from '@plan/social-connectors';

export const connectAccountBody = z
  .object({
    provider: z.enum(PROVIDER_IDS),
    brandId: z.uuid().nullable().optional(),
    /** Test double only: which provider-side account the mock consent screen selects. */
    loginHint: z.string().trim().min(1).max(64).optional(),
  })
  .strict();
export type ConnectAccountBody = z.infer<typeof connectAccountBody>;

export const reauthorizeAccountBody = z
  .object({ loginHint: z.string().trim().min(1).max(64).optional() })
  .strict();
export type ReauthorizeAccountBody = z.infer<typeof reauthorizeAccountBody>;

/** What the web callback page posts after the provider redirected the browser back. */
export const oauthCallbackBody = z
  .object({
    state: z.string().min(16).max(256),
    code: z.string().min(1).max(2048).optional(),
    error: z.string().max(200).optional(),
  })
  .strict();
export type OauthCallbackBody = z.infer<typeof oauthCallbackBody>;

export const updateAccountBody = z
  .object({
    expectedVersion: z.number().int().min(1),
    brandId: z.uuid().nullable(),
  })
  .strict();
export type UpdateAccountBody = z.infer<typeof updateAccountBody>;

export const disconnectAccountBody = z
  .object({ expectedVersion: z.number().int().min(1).optional() })
  .strict();
export type DisconnectAccountBody = z.infer<typeof disconnectAccountBody>;

export const listAccountsQuery = z
  .object({
    provider: z.enum(PROVIDER_IDS).optional(),
    status: z.enum(['connected', 'reauthorization_required', 'disconnected']).optional(),
    brandId: z.uuid().optional(),
  })
  .strict();
export type ListAccountsQuery = z.infer<typeof listAccountsQuery>;

/**
 * Latest metric readings. `postIds` are provider post ids (comma separated), at most 100. At least one of `accountId`
 * and `postIds` is required (an unfiltered scan of an organization's readings is refused); the result is paged
 * (`limit` readings, `offset`) and says whether more exist.
 */
export const listMetricsQuery = z
  .object({
    accountId: z.uuid().optional(),
    postIds: z
      .string()
      .transform((v) => v.split(',').map((x) => x.trim()))
      .pipe(z.array(z.string().min(1).max(200)).min(1).max(100))
      .optional(),
    limit: z.coerce.number().int().min(1).max(1000).default(500),
    offset: z.coerce.number().int().min(0).max(100_000).default(0),
  })
  .strict()
  .refine((q) => q.accountId !== undefined || q.postIds !== undefined, {
    message: 'accountId or postIds is required',
    path: ['accountId'],
  });
export type ListMetricsQuery = z.infer<typeof listMetricsQuery>;
