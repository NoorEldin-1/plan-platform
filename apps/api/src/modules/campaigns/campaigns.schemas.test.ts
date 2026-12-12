import { describe, expect, it } from 'vitest';
import { campaignListQuery, createCampaignBody, updateCampaignBody } from './campaigns.schemas.js';

const brandId = '11111111-1111-4111-8111-111111111111';
const base = { brandId, name: 'Launch', startDate: '2027-01-01', endDate: '2027-01-31' };

describe('campaign schemas', () => {
  it('accepts a minimal campaign and a full one', () => {
    expect(createCampaignBody.safeParse(base).success).toBe(true);
    const full = createCampaignBody.parse({
      ...base,
      objective: 'Awareness',
      budget: '1250.50',
      currency: 'usd',
      channels: ['instagram', 'x', 'instagram'],
      kpis: [{ name: 'Reach', target: 100000, unit: 'people' }],
    });
    expect(full.currency).toBe('USD');
    expect(full.channels).toEqual(['instagram', 'x']);
  });

  it.each([
    ['end before start', { ...base, endDate: '2026-12-31' }],
    ['impossible date', { ...base, startDate: '2027-02-30' }],
    ['budget without currency', { ...base, budget: '10' }],
    ['negative budget', { ...base, budget: '-1', currency: 'USD' }],
    ['three decimals', { ...base, budget: '1.001', currency: 'USD' }],
    ['bad currency', { ...base, budget: '1', currency: 'US' }],
    ['unknown channel', { ...base, channels: ['myspace'] }],
    ['blank kpi', { ...base, kpis: [{ name: ' ' }] }],
    ['too many kpis', { ...base, kpis: Array.from({ length: 21 }, () => ({ name: 'k' })) }],
    ['unknown field', { ...base, extra: 1 }],
  ])('rejects %s', (_n, body) => {
    expect(createCampaignBody.safeParse(body).success).toBe(false);
  });

  it('keeps budgets exact as strings, even at the NUMERIC(18,2) limit', () => {
    for (const v of ['0', '0.10', '9999999999999999.99', '10000000000000.01']) {
      expect(createCampaignBody.parse({ ...base, budget: v, currency: 'USD' }).budget).toBe(v);
    }
    for (const v of ['10000000000000000', '0.001', '1,5', ' 5', '+5', '-0.01']) {
      expect(createCampaignBody.safeParse({ ...base, budget: v, currency: 'USD' }).success).toBe(
        false,
      );
    }
  });

  it('update needs expectedVersion; list defaults to all statuses', () => {
    expect(updateCampaignBody.safeParse({ name: 'x' }).success).toBe(false);
    expect(updateCampaignBody.safeParse({ expectedVersion: 2, budget: null }).success).toBe(true);
    expect(campaignListQuery.parse({}).status).toBe('all');
    expect(campaignListQuery.safeParse({ status: 'nope' }).success).toBe(false);
  });
});
