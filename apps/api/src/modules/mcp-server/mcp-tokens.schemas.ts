import { z } from 'zod';

export const createMcpTokenBody = z.strictObject({
  name: z.string().trim().min(1).max(80),
  scopes: z
    .array(z.enum(['read', 'write']))
    .min(1)
    .max(2),
  expiresInDays: z.union([z.literal(30), z.literal(90), z.literal(365)]),
});
export type CreateMcpTokenInput = z.output<typeof createMcpTokenBody>;
