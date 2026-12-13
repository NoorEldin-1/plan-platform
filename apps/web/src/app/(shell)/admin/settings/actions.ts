'use server';

import type { FeatureFlagKey } from '@plan/types';
import { invalidateFeatureFlagsCache } from '../../../../lib/feature-flags';
import { getSession } from '../../../../lib/session';
import type {
  AiPolicyState,
  AiPolicyValues,
  FeatureFlagsState,
  TenantSettings,
  TenantSettingsInput,
} from '../../../../lib/api/admin';
import { getAdminApi } from '../../../../lib/api/admin.server';
import { toActionResult, type ActionResult } from '../../../../lib/api/org';

/** Server actions behind the admin settings screen: they run with the session's token; the API re-checks everything. */
export async function updateSettingsAction(
  input: TenantSettingsInput,
): Promise<ActionResult<TenantSettings>> {
  return toActionResult(async () => (await getAdminApi()).updateSettings(input));
}

export async function setFlagAction(
  key: FeatureFlagKey,
  value: boolean | null,
): Promise<ActionResult<FeatureFlagsState>> {
  return toActionResult(async () => {
    const state = await (await getAdminApi()).setFlag(key, value);
    // The web server caches flag answers for a few seconds: drop them now so the sidebar changes on the next render.
    invalidateFeatureFlagsCache((await getSession()).organization.id);
    return state;
  });
}

export async function putAiPolicyAction(
  expectedVersion: number | null,
  policy: AiPolicyValues,
): Promise<ActionResult<AiPolicyState>> {
  return toActionResult(async () => (await getAdminApi()).putAiPolicy(expectedVersion, policy));
}
