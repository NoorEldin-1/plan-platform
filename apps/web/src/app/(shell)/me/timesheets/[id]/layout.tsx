import type { ReactNode } from 'react';
import { getTimesheetsApi } from '../../../../../lib/api/timesheets.server';
import { notFoundOnDocumentLoad } from '../../../../../lib/hard-404';
import { load } from '../../../approvals/load';

/** Real HTTP 404 for an unknown timesheet on document requests (lib/hard-404.ts). */
export default async function TimesheetLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  await notFoundOnDocumentLoad(
    async () => (await load(async () => (await getTimesheetsApi()).get(id))).kind === 'notFound',
  );
  return children;
}
