import 'server-only';
import { notFound } from 'next/navigation';
import type { FeatureFlagKey } from '@plan/types';
import { isFeatureOn } from './feature-flags';
import { getSession } from './session';

/**
 * Page-level guard for a feature-flagged route (task 4.6a): call it first in the page (or layout) of a flagged
 * area. When the organization has the feature off it renders the shell 404, like the API's `FEATURE_DISABLED`.
 * The flags come from the per-request session, so this costs no extra request.
 */
export async function requireFeatureOr404(key: FeatureFlagKey): Promise<void> {
  const session = await getSession();
  if (!isFeatureOn(session.featureFlags, key)) notFound();
}
