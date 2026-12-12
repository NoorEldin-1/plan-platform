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
