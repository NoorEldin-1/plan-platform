import type { ReactNode } from 'react';
import { getAutomationApi } from '../../../../../../lib/api/automation.server';
import { notFoundOnDocumentLoad } from '../../../../../../lib/hard-404';
import { load } from '../../../../approvals/load';

/** Real HTTP 404 for an unknown run, or one of another workflow, on document requests (lib/hard-404.ts). */
export default async function RunLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ id: string; runId: string }>;
}) {
  const { id, runId } = await params;
  await notFoundOnDocumentLoad(async () => {
    const run = await load(async () => (await getAutomationApi()).getRun(runId));
    return run.kind === 'notFound' || (run.kind === 'ok' && run.data.workflowId !== id);
  });
  return children;
}
