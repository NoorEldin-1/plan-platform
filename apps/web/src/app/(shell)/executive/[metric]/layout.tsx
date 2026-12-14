import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { isDrilldownMetric } from '../../../../lib/api/executive';

/**
 * An unknown metric is a real 404 (HTTP status included). It is decided here, in the layout, because the page sits
 * under a loading boundary: once the skeleton has streamed, the status can no longer change.
 */
export default async function ExecutiveMetricLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ metric: string }>;
}) {
  const { metric } = await params;
  if (!isDrilldownMetric(metric)) notFound();
  return children;
}
