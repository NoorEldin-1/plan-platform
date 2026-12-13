import { z } from 'zod';
import { isMoneyString } from '../budgets/budgets.math.js';

const id = z.guid().transform((s) => s.toLowerCase());
const date = z.iso.date();

/** The providers a campaign can target (the Studio's supported networks). */
export const CAMPAIGN_CHANNELS = [
  'facebook',
  'instagram',
  'linkedin',
  'tiktok',
  'x',
  'youtube',
  'threads',
  'pinterest',
  'google_business',
] as const;
export const campaignStatus = z.enum([
  'draft',
  'planned',
  'active',
  'paused',
  'completed',
  'cancelled',
]);

const channels = z
  .array(z.enum(CAMPAIGN_CHANNELS))
  .max(CAMPAIGN_CHANNELS.length)
  .transform((c) => [...new Set(c)]);

const kpi = z.strictObject({
  name: z.string().trim().min(1).max(100),
  target: z.number().finite().min(0).max(1e12).nullable().optional(),
  unit: z.string().trim().max(20).nullable().optional(),
});
const kpis = z.array(kpi).max(20);

/** Amount as an exact decimal string ("1250.50"), at most 16 integer digits and 2 decimals, never negative. */
const budget = z
  .string({ error: 'send amounts as decimal strings, e.g. "1250.50"' })
  .refine((v) => isMoneyString(v) && !v.startsWith('-'), 'must be an exact non-negative amount');
const currency = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z]{3}$/, 'Use a 3-letter ISO currency code');

export const createCampaignBody = z
  .strictObject({
    brandId: id,
    name: z.string().trim().min(1).max(200),
    objective: z.string().trim().max(4000).nullish(),
    status: campaignStatus.optional(),
    startDate: date,
    endDate: date,
    ownerMembershipId: id.optional(),
    budget: budget.nullish(),
    currency: currency.nullish(),
    channels: channels.optional(),
    kpis: kpis.optional(),
  })
  .refine((b) => b.endDate >= b.startDate, { path: ['endDate'], message: 'End is before start' })
  .refine((b) => b.budget == null || b.currency != null, {
    path: ['currency'],
    message: 'A budget needs a currency',
  });
export type CreateCampaignBody = z.output<typeof createCampaignBody>;

export const updateCampaignBody = z.strictObject({
  expectedVersion: z.number().int().min(1),
  brandId: id.optional(),
  name: z.string().trim().min(1).max(200).optional(),
  objective: z.string().trim().max(4000).nullable().optional(),
  status: campaignStatus.optional(),
  startDate: date.optional(),
  endDate: date.optional(),
  ownerMembershipId: id.optional(),
  budget: budget.nullable().optional(),
  currency: currency.nullable().optional(),
  channels: channels.optional(),
  kpis: kpis.optional(),
});
export type UpdateCampaignBody = z.output<typeof updateCampaignBody>;

export const campaignListQuery = z.strictObject({
  brandId: id.optional(),
  status: z.union([campaignStatus, z.literal('all')]).default('all'),
  q: z.string().trim().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(24),
  cursor: z.string().max(500).optional(),
});
export type CampaignListQuery = z.output<typeof campaignListQuery>;
