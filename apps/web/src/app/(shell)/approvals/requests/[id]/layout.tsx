import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { getApprovalsApi } from '../../../../../lib/api/approvals.server';
import { isUuid } from '../../../../../lib/auth/api';
import { notFoundOnDocumentLoad } from '../../../../../lib/hard-404';
import { load } from '../../load';

/**
 * Real HTTP 404 (status included) for a malformed id always, and for an unknown id on document requests; both are
 * decided above the page's loading boundary, see lib/hard-404.ts.
 */
export default async function RequestIdLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  await notFoundOnDocumentLoad(
    async () =>
      (await load(async () => (await getApprovalsApi()).getRequest(id))).kind === 'notFound',
  );
  return children;
}
