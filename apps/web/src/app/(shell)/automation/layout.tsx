import type { ReactNode } from 'react';
import '../../../components/automation/automation.css';
import { requireFeatureOr404 } from '../../../lib/feature-guard';

/** Every `/automation` screen is behind the organization's `automation` feature flag (404 when off, like the API). */
export default async function AutomationLayout({ children }: { children: ReactNode }) {
  await requireFeatureOr404('automation');
  return <>{children}</>;
}
