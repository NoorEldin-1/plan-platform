'use server';

import { toActionResult, type ActionResult } from '../../../lib/api/org';
import type {
  Brand,
  BrandInput,
  BrandStatus,
  Campaign,
  CampaignInput,
} from '../../../lib/api/studio';
import { getStudioApi } from '../../../lib/api/studio.server';

/** Server actions behind the Studio brand and campaign screens (the API re-checks every permission). */
const run = <T>(
  fn: (api: Awaited<ReturnType<typeof getStudioApi>>) => Promise<T>,
): Promise<ActionResult<T>> => toActionResult(async () => fn(await getStudioApi()));

export async function createBrandAction(input: BrandInput): Promise<ActionResult<Brand>> {
  return run((api) => api.createBrand(input));
}
export async function updateBrandAction(
  id: string,
  expectedVersion: number,
  input: Partial<BrandInput> & { status?: BrandStatus },
): Promise<ActionResult<Brand>> {
  return run((api) => api.updateBrand(id, expectedVersion, input));
}
export async function createCampaignAction(input: CampaignInput): Promise<ActionResult<Campaign>> {
  return run((api) => api.createCampaign(input));
}
export async function updateCampaignAction(
  id: string,
  expectedVersion: number,
  input: Partial<CampaignInput>,
): Promise<ActionResult<Campaign>> {
  return run((api) => api.updateCampaign(id, expectedVersion, input));
}
