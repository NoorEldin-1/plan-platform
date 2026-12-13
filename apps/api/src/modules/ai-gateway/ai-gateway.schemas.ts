import { z } from 'zod';
import { MAX_CUSTOM_PATTERNS, MAX_PATTERN_LENGTH } from '@plan/ai-sdk';

const providerId = z
  .string()
  .trim()
  .regex(/^[a-z0-9][a-z0-9._-]{0,63}$/, 'lowercase letters, digits, dot, dash or underscore');
const modelId = z.string().trim().min(1).max(200);
/** Budgets are whole units, bounded so they stay exact as JSON numbers. */
const budget = z.number().int().min(0).max(1_000_000_000_000).nullable();

export const putPolicyBody = z
  .object({
    /** The version read; omit (or null) only when no policy row exists yet. */
    expectedVersion: z.number().int().min(1).nullable().optional(),
    allowedProviders: z.array(providerId).max(20),
    allowedModels: z.array(modelId).max(50),
    externalProvidersAllowed: z.boolean(),
    defaultProvider: providerId.nullable(),
    defaultModel: modelId.nullable(),
    monthlyTokenBudget: budget,
    monthlyCostBudgetMicros: budget,
    retentionDays: z.number().int().min(0).max(3650),
    redaction: z
      .object({
        emails: z.boolean(),
        phones: z.boolean(),
        tokens: z.boolean(),
        customPatterns: z
          .array(
            z
              .object({
                name: z.string().trim().min(1).max(40),
                pattern: z.string().min(1).max(MAX_PATTERN_LENGTH),
              })
              .strict(),
          )
          .max(MAX_CUSTOM_PATTERNS),
      })
      .strict(),
  })
  .strict();
export type PutPolicyBody = z.infer<typeof putPolicyBody>;

export const usageQuery = z
  .object({
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();
export type UsageQuery = z.infer<typeof usageQuery>;
