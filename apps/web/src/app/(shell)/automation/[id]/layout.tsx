import type { ReactNode } from 'react';
import { getAutomationApi } from '../../../../lib/api/automation.server';
import { notFoundOnDocumentLoad } from '../../../../lib/hard-404';
import { load } from '../../approvals/load';

/** Real HTTP 404 for an unknown workflow (builder and run list) on document requests (lib/hard-404.ts). */
export default async function WorkflowLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  await notFoundOnDocumentLoad(
    async () =>
      (await load(async () => (await getAutomationApi()).getWorkflow(id))).kind === 'notFound',
  );
  return children;
}
