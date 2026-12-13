'use server';

import { toActionResult, type ActionResult } from '../../../lib/api/org';
import type {
  Brand,
  BrandDetail,
  BrandInput,
  BrandStatus,
  Campaign,
  CampaignInput,
} from '../../../lib/api/studio';
import type { SocialAccount, OauthStart } from '../../../lib/api/studio-social';
import { getStudioApi, getStudioSocialApi } from '../../../lib/api/studio.server';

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

export async function addBrandMemberAction(
  brandId: string,
  membershipId: string,
): Promise<ActionResult<BrandDetail>> {
  return run((api) => api.addBrandMember(brandId, membershipId));
}
export async function removeBrandMemberAction(
  brandId: string,
  membershipId: string,
): Promise<ActionResult<void>> {
  return run((api) => api.removeBrandMember(brandId, membershipId));
}
export async function assignBrandAccountAction(
  brandId: string,
  socialAccountId: string,
): Promise<ActionResult<BrandDetail>> {
  return run((api) => api.assignBrandAccount(brandId, socialAccountId));
}
export async function unassignBrandAccountAction(
  brandId: string,
  socialAccountId: string,
): Promise<ActionResult<void>> {
  return run((api) => api.unassignBrandAccount(brandId, socialAccountId));
}

const runSocial = <T>(
  fn: (api: Awaited<ReturnType<typeof getStudioSocialApi>>) => Promise<T>,
): Promise<ActionResult<T>> => toActionResult(async () => fn(await getStudioSocialApi()));

export async function connectAccountAction(
  provider: string,
  brandId: string | null,
): Promise<ActionResult<OauthStart>> {
  return runSocial((api) => api.connect({ provider, brandId }));
}
export async function reauthorizeAccountAction(id: string): Promise<ActionResult<OauthStart>> {
  return runSocial((api) => api.reauthorize(id));
}
export async function disconnectAccountAction(
  id: string,
  expectedVersion: number,
): Promise<ActionResult<SocialAccount>> {
  return runSocial((api) => api.disconnect(id, expectedVersion));
}
export async function oauthCallbackAction(input: {
  state: string;
  code?: string;
  error?: string;
}): Promise<ActionResult<SocialAccount>> {
  return runSocial((api) => api.callback(input));
}
export async function checkAccountAction(id: string): Promise<ActionResult<SocialAccount>> {
  return runSocial((api) => api.check(id));
}
