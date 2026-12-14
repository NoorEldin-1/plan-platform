import type { ReactNode } from 'react';
import { getContentApprovalsApi } from '../../../../../lib/api/content-approvals.server';
import { notFoundOnDocumentLoad } from '../../../../../lib/hard-404';
import { load } from '../../load';

/** Real HTTP 404 for an unknown content approval on document requests (lib/hard-404.ts). */
export default async function ContentApprovalLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  await notFoundOnDocumentLoad(
    async () =>
      (await load(async () => (await getContentApprovalsApi()).preview(id))).kind === 'notFound',
  );
  return children;
}
